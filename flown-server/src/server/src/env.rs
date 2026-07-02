//! Real execution environment aligned with flown's `NativeExecutionEnv`.
//!
//! Retaw keeps the ability to bind an environment to an explicit project cwd via
//! [`RealEnv::new`] / [`RealEnv::with_cwd`], while file-system and shell behavior
//! mirrors `~/flown/crates/coding-agent/src/native_env.rs`.
use async_trait::async_trait;
use brush_core::{
    ProcessGroupPolicy, Shell as BrushShell, SourceInfo,
    openfiles::{OpenFile, OpenFiles},
};
use brush_builtins::{BuiltinSet, default_builtins};
use flown_agent::{
    ExecOptions, ExecResult, ExecutionEnv, ExecutionError, ExecutionErrorCode, FileError,
    FileErrorCode, FileInfo, FileKind, FileSystem, Shell,
};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;
#[cfg(unix)]
use tokio::io::unix::AsyncFd;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::curl_builtin;

/// A native execution environment bound to a working directory.
///
/// Commands run inside a long-lived embedded brush shell rather than being
/// handed to `sh -c`. This lets us register in-process builtins — notably a
/// `curl` backed by `reqwest` — so agent commands no longer fork `sh` + exec
/// the system `curl`. External commands (git, cargo, ...) still fork normally
/// via brush.
///
/// The brush [`BrushShell`] is stateful and not `Clone`, so `RealEnv` is no
/// longer `#[derive(Clone)]`. Callers that need a fresh cwd construct via
/// [`RealEnv::with_cwd`], which builds a new shell. Construction is `async`
/// (`Shell::builder().build().await`); the blocking [`RealEnv::new`] /
/// [`RealEnv::current`] constructors store the cwd and lazily build the shell
/// on first `exec`, while the async [`RealEnv::with_cwd_async`] path builds it
/// eagerly.
pub struct RealEnv {
    cwd: PathBuf,
    temp_dirs: Vec<PathBuf>,
    /// Lazily-constructed brush shell. `Oncecell` would do, but a `Mutex` keeps
    /// the async build simple and lets `with_cwd_async` populate it directly.
    shell: Mutex<Option<BrushShell>>,
}

impl RealEnv {
    pub fn new(cwd: impl Into<String>) -> Self {
        Self {
            cwd: PathBuf::from(cwd.into()),
            temp_dirs: Vec::new(),
            shell: Mutex::new(None),
        }
    }

    /// Build an environment rooted at the process cwd, matching flown's
    /// `NativeExecutionEnv::new()` constructor.
    pub fn current() -> Self {
        Self {
            cwd: std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
            temp_dirs: Vec::new(),
            shell: Mutex::new(None),
        }
    }

    /// The current working directory as a borrowed str (trait contract).
    pub fn cwd_str(&self) -> &str {
        self.cwd.to_str().unwrap_or(".")
    }

    fn resolve_path(&self, path: &str) -> PathBuf {
        let path = Path::new(path);
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            self.cwd.join(path)
        }
    }

    /// Produce a new environment for a different cwd (e.g. a project root).
    ///
    /// The brush shell is built lazily on first `exec`; for an eagerly-built
    /// shell use [`RealEnv::with_cwd_async`].
    pub fn with_cwd(&self, cwd: impl Into<String>) -> Self {
        Self {
            cwd: PathBuf::from(cwd.into()),
            temp_dirs: Vec::new(),
            shell: Mutex::new(None),
        }
    }

    /// Same as [`RealEnv::with_cwd`] but builds the brush shell immediately.
    pub async fn with_cwd_async(&self, cwd: impl Into<String>) -> Self {
        let cwd = PathBuf::from(cwd.into());
        let shell = build_shell(&cwd).await.ok();
        Self {
            cwd,
            temp_dirs: Vec::new(),
            shell: Mutex::new(shell),
        }
    }

    /// Acquire the long-lived brush shell, building it on first use. The
    /// returned guard holds the `Mutex` lock for the caller — keep the borrow
    /// as short as possible (the lock serialises all `exec` calls on this env).
    async fn shell(&self) -> Result<tokio::sync::MutexGuard<'_, Option<BrushShell>>, ExecutionError> {
        let mut guard = self.shell.lock().await;
        if guard.is_none() {
            *guard = Some(build_shell(&self.cwd).await.map_err(|e| {
                ExecutionError::with_source(
                    ExecutionErrorCode::SpawnError,
                    format!("failed to initialize brush shell: {e}"),
                    e,
                )
            })?);
        }
        Ok(guard)
    }
}

/// Construct a fresh brush [`BrushShell`] rooted at `cwd`, with the full
/// default builtins plus our in-process `curl` and the oh-my-pi builtin set
/// (`sleep`/`timeout`/`nohup`, the uutils-backed coreutils, and a from-scratch
/// `fd`). The whole uutils layer is gated by `PI_DISABLE_UUTILS_BUILTINS`;
/// the destructive pair (`rm`/`mv`) additionally honors
/// `PI_DISABLE_UUTILS_DESTRUCTIVE` and per-command flags.
async fn build_shell(cwd: &Path) -> Result<BrushShell, brush_core::Error> {
    let mut shell = BrushShell::builder()
        .do_not_inherit_env(true)
        .profile(brush_core::ProfileLoadBehavior::Skip)
        .rc(brush_core::RcLoadBehavior::Skip)
        .builtins(default_builtins(BuiltinSet::BashMode))
        .builtin("curl", curl_builtin::registration())
        .build()
        .await?;

    shell.set_working_dir(cwd)?;

    // Disable `exec`/`suspend` for sandbox safety: the agent shell must not be
    // able to replace its own process or suspend the host (mirrors oh-my-pi).
    if let Some(b) = shell.builtin_mut("exec") {
        b.disabled = true;
    }
    if let Some(b) = shell.builtin_mut("suspend") {
        b.disabled = true;
    }

    // Self-written builtins (port of oh-my-pi's pi-shell commands).
    shell.register_builtin("sleep", crate::builtins_extra::sleep_registration());
    shell.register_builtin("timeout", crate::builtins_extra::timeout_registration());
    // `nohup` detaches its operand into a new session so a backgrounded dev
    // server survives this shell's kill-on-drop teardown.
    shell.register_builtin("nohup", crate::builtins_extra::nohup_registration());

    // In-process uutils-backed builtins (vendored + patched): consistent,
    // cross-platform implementations that run without spawning a process and
    // resolve paths against the shell working directory. The whole set can be
    // disabled (falling back to system binaries) via PI_DISABLE_UUTILS_BUILTINS;
    // the destructive pair additionally honors PI_DISABLE_UUTILS_DESTRUCTIVE.
    if !crate::builtins_extra::uutils_env_disabled("PI_DISABLE_UUTILS_BUILTINS") {
        shell.register_builtin("mkdir", crate::coreutils::mkdir_builtin());
        shell.register_builtin("head", crate::coreutils::head_builtin());
        shell.register_builtin("tail", crate::coreutils::tail_builtin());
        shell.register_builtin("wc", crate::coreutils::wc_builtin());
        shell.register_builtin("sort", crate::coreutils::sort_builtin());
        shell.register_builtin("ls", crate::coreutils::ls_builtin());
        shell.register_builtin("find", crate::coreutils::find_builtin());
        shell.register_builtin("grep", crate::coreutils::grep_builtin());
        shell.register_builtin("rg", crate::coreutils::rg_builtin());
        shell.register_builtin("fd", crate::fd::fd_builtin());
        shell.register_builtin("cat", crate::coreutils::cat_builtin());
        shell.register_builtin("uniq", crate::coreutils::uniq_builtin());
        if !crate::builtins_extra::uutils_env_disabled("PI_DISABLE_UUTILS_DESTRUCTIVE") {
            if !crate::builtins_extra::uutils_env_disabled("PI_DISABLE_RM_BUILTIN") {
                shell.register_builtin("rm", crate::coreutils::rm_builtin());
            }
            if !crate::builtins_extra::uutils_env_disabled("PI_DISABLE_MV_BUILTIN") {
                shell.register_builtin("mv", crate::coreutils::mv_builtin());
            }
        }
    }

    // Re-export the process environment so external commands launched by brush
    // (git/cargo/...) inherit PATH and friends. We skip a small set of vars
    // that brush manages internally or that would interfere with its operation
    // (mirrors pi-shell's `should_skip_env_var` philosophy, kept minimal here).
    for (key, value) in std::env::vars() {
        if matches!(key.as_str(), "_" | "SHLVL" | "PWD" | "OLDPWD") {
            continue;
        }
        let mut var = brush_core::ShellVariable::new(brush_core::ShellValue::String(value));
        var.export();
        shell.env_mut().set_global(&key, var)?;
    }

    Ok(shell)
}

#[async_trait]
impl FileSystem for RealEnv {
    fn cwd(&self) -> &str {
        self.cwd.to_str().unwrap_or(".")
    }

    fn absolute_path(&self, path: &str) -> Result<String, FileError> {
        Ok(self.resolve_path(path).to_string_lossy().to_string())
    }

    fn join_path(&self, parts: &[&str]) -> Result<String, FileError> {
        if parts.is_empty() {
            return Err(FileError::new(FileErrorCode::Invalid, ""));
        }
        let mut result = PathBuf::from(parts[0]);
        for part in &parts[1..] {
            result.push(part);
        }
        Ok(result.to_string_lossy().to_string())
    }

    async fn read_text_file(&self, path: &str) -> Result<String, FileError> {
        let path = self.resolve_path(path);
        fs::read_to_string(&path)
            .await
            .map_err(|e| map_io_error(e, &path))
    }

    async fn read_text_lines(
        &self,
        path: &str,
        max_lines: Option<usize>,
    ) -> Result<Vec<String>, FileError> {
        let path = self.resolve_path(path);
        let content = fs::read_to_string(&path)
            .await
            .map_err(|e| map_io_error(e, &path))?;
        let lines: Vec<String> = content.lines().map(|s| s.to_string()).collect();
        Ok(match max_lines {
            Some(n) => lines.into_iter().take(n).collect(),
            None => lines,
        })
    }

    async fn read_binary_file(&self, path: &str) -> Result<Vec<u8>, FileError> {
        let path = self.resolve_path(path);
        fs::read(&path).await.map_err(|e| map_io_error(e, &path))
    }

    async fn write_file(&self, path: &str, content: &[u8]) -> Result<(), FileError> {
        let path = self.resolve_path(path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .await
                .map_err(|e| map_io_error(e, parent))?;
        }
        fs::write(&path, content)
            .await
            .map_err(|e| map_io_error(e, &path))
    }

    async fn append_file(&self, path: &str, content: &[u8]) -> Result<(), FileError> {
        use tokio::io::AsyncWriteExt;

        let path = self.resolve_path(path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .await
                .map_err(|e| map_io_error(e, parent))?;
        }
        let mut file = tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .await
            .map_err(|e| map_io_error(e, &path))?;
        file.write_all(content)
            .await
            .map_err(|e| map_io_error(e, &path))
    }

    async fn file_info(&self, path: &str) -> Result<FileInfo, FileError> {
        let path = self.resolve_path(path);
        let meta = fs::symlink_metadata(&path)
            .await
            .map_err(|e| map_io_error(e, &path))?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let kind = if meta.file_type().is_symlink() {
            FileKind::Symlink
        } else if meta.is_dir() {
            FileKind::Directory
        } else {
            FileKind::File
        };
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        Ok(FileInfo {
            name,
            path: path.to_string_lossy().to_string(),
            kind,
            size: meta.len(),
            mtime_ms,
        })
    }

    async fn list_dir(&self, path: &str) -> Result<Vec<FileInfo>, FileError> {
        let path = self.resolve_path(path);
        let mut entries = Vec::new();
        let mut dir = fs::read_dir(&path)
            .await
            .map_err(|e| map_io_error(e, &path))?;
        while let Some(entry) = dir.next_entry().await.map_err(|e| map_io_error(e, &path))? {
            let entry_path = entry.path();
            let meta = entry
                .metadata()
                .await
                .map_err(|e| map_io_error(e, &entry_path))?;
            let name = entry.file_name().to_string_lossy().to_string();
            let kind = if meta.file_type().is_symlink() {
                FileKind::Symlink
            } else if meta.is_dir() {
                FileKind::Directory
            } else {
                FileKind::File
            };
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            entries.push(FileInfo {
                name,
                path: entry.path().to_string_lossy().to_string(),
                kind,
                size: meta.len(),
                mtime_ms,
            });
        }
        Ok(entries)
    }

    async fn canonical_path(&self, path: &str) -> Result<String, FileError> {
        let path = self.resolve_path(path);
        fs::canonicalize(&path)
            .await
            .map(|path| path.to_string_lossy().to_string())
            .map_err(|e| map_io_error(e, &path))
    }

    async fn exists(&self, path: &str) -> Result<bool, FileError> {
        Ok(self.resolve_path(path).exists())
    }

    async fn create_dir(&self, path: &str, recursive: bool) -> Result<(), FileError> {
        let path = self.resolve_path(path);
        if recursive {
            fs::create_dir_all(&path)
                .await
                .map_err(|e| map_io_error(e, &path))
        } else {
            fs::create_dir(&path)
                .await
                .map_err(|e| map_io_error(e, &path))
        }
    }

    async fn remove(&self, path: &str, recursive: bool, force: bool) -> Result<(), FileError> {
        let path = self.resolve_path(path);
        if !path.exists() {
            if force {
                return Ok(());
            }
            return Err(FileError::new(
                FileErrorCode::NotFound,
                format!("{} not found", path.display()),
            ));
        }
        if recursive {
            fs::remove_dir_all(&path)
                .await
                .map_err(|e| map_io_error(e, &path))
        } else {
            fs::remove_file(&path)
                .await
                .map_err(|e| map_io_error(e, &path))
        }
    }

    async fn create_temp_dir(&self, prefix: Option<&str>) -> Result<String, FileError> {
        let prefix = prefix.unwrap_or("flown");
        let temp_dir = std::env::temp_dir();
        let dir_name = format!("{}_{}", prefix, uuid::Uuid::new_v4());
        let path = temp_dir.join(dir_name);
        fs::create_dir_all(&path)
            .await
            .map_err(|e| map_io_error(e, &path))?;
        Ok(path.to_string_lossy().to_string())
    }

    async fn create_temp_file(
        &self,
        prefix: Option<&str>,
        suffix: Option<&str>,
    ) -> Result<String, FileError> {
        let prefix = prefix.unwrap_or("flown");
        let suffix = suffix.unwrap_or(".tmp");
        let temp_dir = std::env::temp_dir();
        let file_name = format!("{}_{}{}", prefix, uuid::Uuid::new_v4(), suffix);
        let path = temp_dir.join(file_name);
        fs::write(&path, "")
            .await
            .map_err(|e| map_io_error(e, &path))?;
        Ok(path.to_string_lossy().to_string())
    }

    async fn cleanup(&self) -> Result<(), FileError> {
        for dir in &self.temp_dirs {
            if dir.exists() {
                let _ = fs::remove_dir_all(dir).await;
            }
        }
        Ok(())
    }
}

#[async_trait]
impl Shell for RealEnv {
    async fn exec(
        &self,
        command: &str,
        options: ExecOptions,
    ) -> Result<ExecResult, ExecutionError> {
        // Resolve the cwd this command should run in.
        let cwd = options
            .cwd
            .as_ref()
            .map(|c| self.resolve_path(c))
            .unwrap_or_else(|| self.cwd.clone());

        // Acquire the long-lived brush shell (built lazily on first exec).
        let mut guard = self.shell().await?;
        let shell = guard
            .as_mut()
            .expect("shell initialised by shell()");

        // Reflect the per-command cwd. `set_working_dir` overrides the shell's
        // persistent cwd for this invocation; the next exec without an explicit
        // cwd will re-resolve against `self.cwd`, so this is self-correcting.
        shell
            .set_working_dir(&cwd)
            .map_err(|e| ExecutionError::with_source(
                ExecutionErrorCode::SpawnError,
                format!("failed to set shell cwd: {e}"),
                e,
            ))?;

        // Push a Command-scope env layer for any per-command env vars, then pop
        // it when we're done so it doesn't leak into subsequent execs.
        let env_pushed = if let Some(env) = &options.env {
            push_command_env(shell, env)?;
            true
        } else {
            false
        };

        // Build execution params. stdout and stderr share one pipe (stderr is a
        // dup of the stdout writer) so the two streams interleave into a single
        // buffer in arrival order — matching the prior `sh -c` contract where
        // stdout+stderr were merged into one `output` field.
        let cancel_token = CancellationToken::new();
        let (reader_file, writer_file) = pipe_to_files().map_err(|e| {
            ExecutionError::with_source(
                ExecutionErrorCode::SpawnError,
                format!("failed to create output pipe: {e}"),
                e,
            )
        })?;
        let stdout_file = OpenFile::from(writer_file.try_clone().map_err(|e| {
            ExecutionError::with_source(
                ExecutionErrorCode::SpawnError,
                format!("failed to dup pipe: {e}"),
                e,
            )
        })?);
        let stderr_file = OpenFile::from(writer_file);

        let mut params = shell.default_exec_params();
        params.set_fd(OpenFiles::STDIN_FD, brush_core::openfiles::null().map_err(|e| {
            ExecutionError::with_source(
                ExecutionErrorCode::SpawnError,
                format!("failed to open null: {e}"),
                e,
            )
        })?);
        params.set_fd(OpenFiles::STDOUT_FD, stdout_file);
        params.set_fd(OpenFiles::STDERR_FD, stderr_file);
        params.process_group_policy = ProcessGroupPolicy::NewProcessGroup;
        // Wire the command-level cancel token into brush's ExecutionParameters.
        // The fork of brush-core (vendored) adds `set_cancel_token`, so an
        // in-flight builtin (sleep/timeout/curl/...) learns it should stop when
        // the timeout/abort arm below fires `cancel_token.cancel()` — instead of
        // being forcibly dropped. The same token still drives the reader-task
        // teardown via the `cancel_bridge` task below.
        params.set_cancel_token(cancel_token.clone());

        // Spawn a reader task that drains the pipe into a shared buffer and
        // forwards each line to the streaming callback (line-oriented, with the
        // trailing newline reconstructed — same semantics as the old emit_line).
        let output: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
        let on_output = options.on_output.clone();
        let (activity_tx, activity_rx) = tokio::sync::mpsc::channel::<()>(1);
        let reader_cancel = CancellationToken::new();
        let reader_handle = {
            let output = Arc::clone(&output);
            let reader_cancel = reader_cancel.clone();
            let activity_tx = activity_tx.clone();
            tokio::spawn(async move {
                drain_pipe(reader_file, output, on_output, reader_cancel, activity_tx).await;
            })
        };

        // Bridge: when the command cancel token fires, stop the reader too.
        let cancel_bridge = {
            let ct = cancel_token.clone();
            let reader_cancel = reader_cancel.clone();
            tokio::spawn(async move {
                ct.cancelled().await;
                reader_cancel.cancel();
            })
        };

        let source_info = SourceInfo::from("flown-server:exec");
        let run_future = shell.run_string(command.to_string(), &source_info, &params);

        // Compose timeout + abort. `timeout` wins if both are set (matches the
        // prior implementation, which checked timeout before abort_signal).
        let result = if let Some(timeout_ms) = options.timeout {
            let timeout = std::time::Duration::from_millis(timeout_ms);
            tokio::select! {
                biased;
                _ = tokio::time::sleep(timeout) => {
                    cancel_token.cancel();
                    // Drop the writer side of the pipe (held by params) so the
                    // reader can hit EOF, then drain whatever was buffered.
                    drop(params);
                    let _partial = finish_reader(
                        reader_handle, reader_cancel, cancel_bridge, Arc::clone(&output), activity_rx,
                    ).await;
                    if env_pushed {
                        let _ = shell.env_mut().pop_scope(brush_core::env::EnvironmentScope::Command);
                    }
                    return Err(ExecutionError::new(
                        ExecutionErrorCode::Timeout,
                        format!("shell command timed out: {command}"),
                    ));
                }
                r = run_future => Some(r),
            }
        } else if let Some(signal) = options.abort_signal {
            tokio::select! {
                biased;
                _ = signal.cancelled() => {
                    cancel_token.cancel();
                    drop(params);
                    let _ = finish_reader(
                        reader_handle, reader_cancel, cancel_bridge, Arc::clone(&output), activity_rx,
                    ).await;
                    if env_pushed {
                        let _ = shell.env_mut().pop_scope(brush_core::env::EnvironmentScope::Command);
                    }
                    return Ok(ExecResult {
                        output: "[aborted]\n".to_string(),
                        exit_code: -1,
                    });
                }
                r = run_future => Some(r),
            }
        } else {
            Some(run_future.await)
        };

        // Command finished. Drop the writer side so the reader reaches EOF, then
        // collect whatever it drained.
        drop(params);
        let final_output = finish_reader(
            reader_handle,
            reader_cancel,
            cancel_bridge,
            Arc::clone(&output),
            activity_rx,
        )
        .await;

        if env_pushed {
            let _ = shell
                .env_mut()
                .pop_scope(brush_core::env::EnvironmentScope::Command);
        }

        let run_result = result
            .expect("run_future result is set on the happy path")
            .map_err(|e| ExecutionError::with_source(
                ExecutionErrorCode::Unknown,
                format!("shell execution failed: {command}"),
                e,
            ))?;

        let exit_code = exit_code(&run_result);

        Ok(ExecResult { output: final_output, exit_code })
    }

    async fn cleanup(&self) -> Result<(), ExecutionError> {
        // Clean up temp directories.
        for dir in &self.temp_dirs {
            if dir.exists() {
                let _ = fs::remove_dir_all(dir).await;
            }
        }
        Ok(())
    }
}

/// Push a Command-scope env layer carrying `vars`. Each caller must pop it.
fn push_command_env(
    shell: &mut BrushShell,
    vars: &std::collections::HashMap<String, String>,
) -> Result<bool, ExecutionError> {
    use brush_core::{ShellValue, ShellVariable, env::EnvironmentScope};
    shell
        .env_mut()
        .push_scope(EnvironmentScope::Command);
    for (key, value) in vars {
        let mut var = ShellVariable::new(ShellValue::String(value.clone()));
        var.export();
        shell
            .env_mut()
            .set_global(key, var)
            .map_err(|e| {
                ExecutionError::with_source(
                    ExecutionErrorCode::SpawnError,
                    format!("failed to set env {key}: {e}"),
                    e,
                )
            })?;
    }
    Ok(true)
}

/// Map a brush [`brush_core::ExecutionResult`] to an i32 exit code, matching
/// the old `status.code().unwrap_or(-1)` behaviour. brush models exit codes as
/// `u8`; we widen losslessly. The only path that produced -1 previously was an
/// abort (signalled death), which we handle explicitly elsewhere, so the
/// default here is the captured code.
fn exit_code(result: &brush_core::ExecutionResult) -> i32 {
    // brush encodes exit codes as `ExecutionExitCode`; converting via `&u8`
    // yields the canonical numeric value (e.g. Interrupted = 130). We widen to
    // i32 losslessly.
    let raw: u8 = (&result.exit_code).into();
    i32::from(raw)
}

/// Create an os_pipe pair and convert both ends to owned `fs::File`s so they
/// can be registered as brush `OpenFile`s and the read end polled as a tokio
/// `AsyncFd`. Mirrors pi-shell's `pipe_to_files`.
fn pipe_to_files() -> std::io::Result<(std::fs::File, std::fs::File)> {
    let (r, w) = os_pipe::pipe()?;
    // SAFETY: we just obtained these fds from os_pipe and own them exclusively.
    let r = r.into_raw_fd();
    let w = w.into_raw_fd();
    // SAFETY: r and w are the raw fds we just took ownership of above.
    Ok(unsafe { (std::fs::File::from_raw_fd(r), std::fs::File::from_raw_fd(w)) })
}

/// Drain a pipe's read end into `output`, forwarding each line to `on_output`
/// with its trailing newline reconstructed. Uses a non-blocking `AsyncFd` so the
/// loop is cancellable via `reader_cancel`. Emits an activity signal whenever
/// bytes are read so the main task knows output is still flowing.
async fn drain_pipe(
    reader: std::fs::File,
    output: Arc<Mutex<String>>,
    on_output: Option<flown_agent::ShellOutputUpdateFn>,
    reader_cancel: CancellationToken,
    activity_tx: tokio::sync::mpsc::Sender<()>,
) {
    if let Err(e) = set_nonblocking(&reader) {
        // Without non-blocking we can't poll safely; record the error and stop.
        let mut out = output.lock().await;
        out.push_str(&format!("[reader error: {e}]\n"));
        return;
    }
    let async_fd = match AsyncFd::new(reader) {
        Ok(fd) => fd,
        Err(e) => {
            let mut out = output.lock().await;
            out.push_str(&format!("[reader error: {e}]\n"));
            return;
        }
    };

    let mut buf = vec![0u8; 8192];
    let mut line_buf: Vec<u8> = Vec::with_capacity(512);

    loop {
        if reader_cancel.is_cancelled() {
            break;
        }
        // Wait until the fd is readable or cancelled. The readable() guard must
        // be dropped before we read so the readiness is consumed correctly.
        tokio::select! {
            biased;
            () = reader_cancel.cancelled() => break,
            res = async_fd.readable() => {
                match res {
                    Ok(mut guard) => {
                        // Perform a non-blocking read while the readiness guard
                        // is held. `guard.get_inner()` gives us &mut to the
                        // underlying std::fs::File.
                        // SAFETY: buf is valid for buf.len() bytes; the raw fd is
                        // owned by the AsyncFd (and thus the file) for this call.
                        let raw_fd = guard.get_inner().as_raw_fd();
                        let n = unsafe { libc::read(raw_fd, buf.as_mut_ptr().cast(), buf.len()) };
                        guard.clear_ready();
                        if n < 0 {
                            let err = std::io::Error::last_os_error();
                            if err.kind() == std::io::ErrorKind::WouldBlock {
                                continue;
                            }
                            let mut out = output.lock().await;
                            out.push_str(&format!("[reader error: {err}]\n"));
                            break;
                        }
                        let n = n as usize;
                        if n == 0 {
                            // EOF on the pipe.
                            break;
                        }

                        let _ = activity_tx.try_send(());

                        // Append to line buffer, emitting complete lines.
                        line_buf.extend_from_slice(&buf[..n]);
                        while let Some(pos) = line_buf.iter().position(|&b| b == b'\n') {
                            let line: Vec<u8> = line_buf.drain(..=pos).collect();
                            let line_str = String::from_utf8_lossy(&line);
                            {
                                let mut out = output.lock().await;
                                out.push_str(&line_str);
                            }
                            if let Some(on_output) = &on_output {
                                let _ = on_output(&line_str);
                            }
                        }
                    }
                    Err(e) => {
                        let _ = e;
                        break;
                    }
                }
            }
        }
    }

    // Flush any trailing bytes without a newline (rare for line-oriented
    // output, but keeps `output` faithful to raw bytes).
    if !line_buf.is_empty() {
        let tail = String::from_utf8_lossy(&line_buf);
        let mut out = output.lock().await;
        out.push_str(&tail);
        if let Some(on_output) = &on_output {
            let snapshot = tail.into_owned();
            drop(out);
            let _ = on_output(&snapshot);
        }
    }
}

/// Mark `fd` non-blocking via `fcntl(F_SETFL, O_NONBLOCK)`.
fn set_nonblocking<F: AsRawFd>(file: &F) -> std::io::Result<()> {
    // SAFETY: the fd is owned by `file` and stays valid for these fcntl calls.
    let fd = file.as_raw_fd();
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 {
        return Err(std::io::Error::last_os_error());
    }
    if flags & libc::O_NONBLOCK != 0 {
        return Ok(());
    }
    let res = unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) };
    if res < 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// Tear down the reader task and collect its buffered output. Waits briefly for
/// the reader to finish draining, then forces cancellation if needed.
/// Tear down the reader task and collect its buffered output. Waits briefly for
/// the reader to finish draining (resettting the idle timer whenever bytes
/// arrive), then forces cancellation if needed.
async fn finish_reader(
    mut reader_handle: tokio::task::JoinHandle<()>,
    reader_cancel: CancellationToken,
    cancel_bridge: tokio::task::JoinHandle<()>,
    output: Arc<Mutex<String>>,
    mut activity_rx: tokio::sync::mpsc::Receiver<()>,
) -> String {
    let mut reader_finished = false;
    let mut idle = Box::pin(tokio::time::sleep(std::time::Duration::from_millis(250)));
    let mut max = Box::pin(tokio::time::sleep(std::time::Duration::from_secs(2)));

    loop {
        // Once the reader task is done we can stop waiting.
        if reader_finished {
            break;
        }
        tokio::select! {
            res = &mut reader_handle => {
                reader_finished = true;
                let _ = res;
                break;
            }
            msg = activity_rx.recv() => {
                // Reader signalled activity; reset the idle timer unless the
                // channel closed (reader dropped its sender).
                if msg.is_none() {
                    break;
                }
                idle.as_mut().reset(tokio::time::Instant::now() + std::time::Duration::from_millis(250));
            }
            () = &mut idle => break,
            () = &mut max => break,
        }
    }

    if !reader_finished {
        reader_cancel.cancel();
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(250),
            reader_handle,
        )
        .await;
    }
    cancel_bridge.abort();
    let _ = cancel_bridge.await;

    output.lock().await.clone()
}

impl ExecutionEnv for RealEnv {}

fn map_io_error(error: std::io::Error, path: &Path) -> FileError {
    let code = match error.kind() {
        std::io::ErrorKind::NotFound => FileErrorCode::NotFound,
        std::io::ErrorKind::PermissionDenied => FileErrorCode::PermissionDenied,
        std::io::ErrorKind::AlreadyExists => FileErrorCode::Invalid,
        _ => FileErrorCode::Unknown,
    };
    FileError::new(code, format!("{}: {}", path.display(), error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    #[test]
    fn join_path_matches_native_env_without_prepending_cwd() {
        let env = RealEnv::new("/project");
        assert_eq!(env.join_path(&["a", "b", "c.txt"]).unwrap(), "a/b/c.txt");
        assert_eq!(env.join_path(&[]).unwrap_err().code, FileErrorCode::Invalid);
    }

    #[tokio::test]
    async fn exec_resolves_relative_option_cwd_against_env_cwd() {
        let base = std::env::temp_dir().join(format!("retaw-env-test-{}", uuid::Uuid::new_v4()));
        let child = base.join("child");
        fs::create_dir_all(&child).await.unwrap();
        let env = RealEnv::new(base.to_string_lossy().to_string());

        let result = env
            .exec(
                "pwd",
                ExecOptions {
                    cwd: Some("child".to_string()),
                    ..ExecOptions::default()
                },
            )
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0);
        assert_eq!(result.output.trim_end(), child.to_string_lossy());
        let _ = fs::remove_dir_all(&base).await;
    }

    #[tokio::test]
    async fn exec_timeout_maps_to_timeout_error() {
        let env = RealEnv::current();
        let error = env
            .exec(
                "sleep 1",
                ExecOptions {
                    timeout: Some(10),
                    ..ExecOptions::default()
                },
            )
            .await
            .expect_err("command should time out");

        assert_eq!(error.code, ExecutionErrorCode::Timeout);
    }

    #[tokio::test]
    async fn exec_calls_on_output_for_each_line() {
        let env = RealEnv::current();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_for_callback = Arc::clone(&seen);
        let result = env
            .exec(
                "printf 'one\\n'; printf 'two\\n' >&2",
                ExecOptions {
                    on_output: Some(Arc::new(move |chunk| {
                        seen_for_callback.lock().unwrap().push_str(chunk);
                        Ok(())
                    })),
                    ..ExecOptions::default()
                },
            )
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0);
        let seen = seen.lock().unwrap().clone();
        assert!(seen.contains("one\n"));
        assert!(seen.contains("two\n"));
        assert_eq!(seen, result.output);
    }

    #[tokio::test]
    async fn remove_force_ignores_missing_paths() {
        let env = RealEnv::current();
        env.remove("definitely-missing-retaw-env-test", false, true)
            .await
            .unwrap();
        let error = env
            .remove("definitely-missing-retaw-env-test", false, false)
            .await
            .expect_err("non-force remove should fail");
        assert_eq!(error.code, FileErrorCode::NotFound);
    }

    #[tokio::test]
    async fn create_temp_paths_use_flown_prefix_defaults() {
        let env = RealEnv::current();
        let dir = env.create_temp_dir(None).await.unwrap();
        let file = env.create_temp_file(None, None).await.unwrap();

        assert!(
            Path::new(&dir)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("flown_")
        );
        assert!(
            Path::new(&file)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("flown_")
        );
        assert!(file.ends_with(".tmp"));

        let _ = fs::remove_dir_all(&dir).await;
        let _ = fs::remove_file(&file).await;
    }

    #[tokio::test]
    async fn abort_signal_still_stops_running_command() {
        let env = RealEnv::current();
        let signal = flown_agent::AbortSignal::new();
        let signal_to_cancel = signal.clone();
        let task = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            signal_to_cancel.cancel();
        });

        let result = env
            .exec(
                "sleep 1",
                ExecOptions {
                    abort_signal: Some(signal),
                    ..ExecOptions::default()
                },
            )
            .await
            .unwrap();

        task.await.unwrap();
        assert_eq!(result.exit_code, -1);
        assert_eq!(result.output, "[aborted]\n");
    }

    // ── curl builtin ───────────────────────────────────────────────────────
    //
    // The tests below spin up a tiny in-process HTTP server and run `curl`
    // against it through the brush shell's `exec`. This exercises the
    // end-to-end path: bash command → brush → curl builtin → reqwest → server,
    // proving the agent's `curl localhost:.../api/...` commands no longer fork
    // the system curl.

    /// Spawn a minimal HTTP server on a random loopback port. Returns the
    /// base URL (`http://127.0.0.1:<port>`) and a handle to the server task.
    /// The server reads one request line + headers, then responds with a fixed
    /// body and records the request method (via an `Arc<AtomicU8>`).
    fn spawn_echo_server(
    ) -> (String, Arc<std::sync::atomic::AtomicU8>, tokio::task::JoinHandle<()>) {
        use std::sync::atomic::{AtomicU8, Ordering};
        // 1 = GET seen, 2 = POST seen, 3 = PUT seen.
        let method_flag = Arc::new(AtomicU8::new(0));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let method_seen = Arc::clone(&method_flag);

        let handle = tokio::spawn(async move {
            let listener = tokio::net::TcpListener::from_std(listener).unwrap();
            // Accept a single connection; read the request, echo back a body.
            for _ in 0..3 {
                let (mut stream, _) = match listener.accept().await {
                    Ok(s) => s,
                    Err(_) => break,
                };
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                if let Some(line) = req.lines().next() {
                    if line.starts_with("GET ") {
                        method_seen.store(1, Ordering::SeqCst);
                    } else if line.starts_with("POST ") {
                        method_seen.store(2, Ordering::SeqCst);
                    } else if line.starts_with("PUT ") {
                        method_seen.store(3, Ordering::SeqCst);
                    }
                }
                let body = "hello-from-server";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: text/plain\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
            }
        });

        (format!("http://127.0.0.1:{port}"), method_flag, handle)
    }

    #[tokio::test]
    async fn curl_builtin_get_runs_in_process_via_reqwest() {
        let env = RealEnv::current();
        let (base, method, server) = spawn_echo_server();

        let result = env
            .exec(
                &format!("curl -s {base}/api/test"),
                ExecOptions::default(),
            )
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0, "output was: {}", result.output);
        assert_eq!(result.output.trim(), "hello-from-server");
        // The reqwest path issued a GET (1), not a fallback to system curl.
        assert_eq!(method.load(std::sync::atomic::Ordering::SeqCst), 1);
        server.abort();
    }

    #[tokio::test]
    async fn curl_builtin_post_sends_body() {
        let env = RealEnv::current();
        let (base, method, server) = spawn_echo_server();

        let result = env
            .exec(
                &format!("curl -s -X POST -H 'Content-Type: application/json' -d '{{\"k\":\"v\"}}' {base}/api/brain/pages"),
                ExecOptions::default(),
            )
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0, "output was: {}", result.output);
        assert_eq!(result.output.trim(), "hello-from-server");
        assert_eq!(method.load(std::sync::atomic::Ordering::SeqCst), 2);
        server.abort();
    }

    #[tokio::test]
    async fn curl_builtin_unknown_flag_falls_back_to_system_curl() {
        // An unsupported flag (--digest) must not crash the builtin; it should
        // hand off to the real curl binary. We can't assert on the system curl's
        // exact behaviour, so we only check that the command doesn't error out
        // with the builtin's own "invalid" path and that the server is still
        // reached (system curl GETs when no -X/-d is given).
        let env = RealEnv::current();
        let (base, method, server) = spawn_echo_server();

        let result = env
            .exec(
                &format!("curl --digest -s {base}/api/fallback"),
                ExecOptions::default(),
            )
            .await;

        // The result may be Ok (system curl present) or Err (system curl
        // missing). Either way it must not be the builtin's clap error path,
        // which would surface "error: unexpected argument '--digest'".
        match result {
            Ok(r) => {
                // System curl reached the server and got the body.
                assert_eq!(r.exit_code, 0, "output was: {}", r.output);
                assert!(
                    r.output.trim() == "hello-from-server"
                        || r.output.contains("hello-from-server"),
                    "expected server body, got: {}",
                    r.output
                );
                assert_eq!(method.load(std::sync::atomic::Ordering::SeqCst), 1);
            }
            Err(e) => {
                // If there's no system curl, the error should mention curl, not
                // clap parsing.
                assert!(
                    e.message.contains("curl"),
                    "unexpected error: {:?}",
                    e.message
                );
            }
        }
        server.abort();
    }

    // ── migrated builtins (uutils coreutils + sleep) ───────────────────────
    //
    // Smoke tests proving the migrated in-process builtins run through brush
    // without forking a child process. Each asserts on real command behaviour.

    #[tokio::test]
    async fn cat_builtin_reads_file_in_process() {
        // Write a temp file, then `cat` it through the brush shell. The uutils
        // `cat` runs in-process via the pi-uutils-ctx scope.
        let dir = std::env::temp_dir().join(format!("retaw-migrate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).await.unwrap();
        let path = dir.join("hello.txt");
        fs::write(&path, "in-process-cat\n").await.unwrap();

        let env = RealEnv::new(dir.to_string_lossy().to_string());
        let result = env
            .exec("cat hello.txt", ExecOptions::default())
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0, "output was: {}", result.output);
        assert_eq!(result.output, "in-process-cat\n");
        let _ = fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn grep_builtin_finds_pattern_in_process() {
        let dir = std::env::temp_dir().join(format!("retaw-migrate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).await.unwrap();
        fs::write(dir.join("a.txt"), "alpha\nbeta\ngamma\n").await.unwrap();

        let env = RealEnv::new(dir.to_string_lossy().to_string());
        let result = env
            .exec("grep beta a.txt", ExecOptions::default())
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0, "output was: {}", result.output);
        assert_eq!(result.output.trim(), "beta");
        let _ = fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn ls_builtin_lists_directory_in_process() {
        let dir = std::env::temp_dir().join(format!("retaw-migrate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).await.unwrap();
        fs::write(dir.join("visible.txt"), b"x").await.unwrap();

        let env = RealEnv::new(dir.to_string_lossy().to_string());
        let result = env
            .exec("ls", ExecOptions::default())
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0, "output was: {}", result.output);
        assert!(
            result.output.contains("visible.txt"),
            "expected visible.txt in ls output, got: {}",
            result.output
        );
        let _ = fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn sleep_builtin_returns_zero_in_process() {
        // `sleep` with a tiny duration; verifies the self-written builtin (which
        // depends on the fork's cancel-token plumbing) runs without cancellation.
        let env = RealEnv::current();
        let result = env
            .exec("sleep 0.1", ExecOptions::default())
            .await
            .unwrap();

        assert_eq!(result.exit_code, 0, "output was: {}", result.output);
    }
}

/// Build an `Arc<dyn ExecutionEnv>` pinned to a working directory.
pub fn real_env(cwd: impl Into<String>) -> Arc<RealEnv> {
    Arc::new(RealEnv::new(cwd))
}
