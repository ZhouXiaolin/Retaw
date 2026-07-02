//! In-process `curl` builtin for the embedded brush shell.
//!
//! When the agent's bash tool runs `curl ...`, brush resolves it to this builtin
//! instead of forking `sh` + exec'ing the system `curl`. The common subset of
//! flags is translated into a [`reqwest`] request; any flag we don't understand
//! causes the whole argv to fall through to the real `curl` binary so we never
//! silently drop capability.
//!
//! Implementation note: brush's `Command` dispatcher calls `T::new(args)` (which
//! runs clap) *before* `execute`, and on a clap error it short-circuits — our
//! `execute` would never run. To preserve a fallback path we override `new` so
//! it always succeeds: it runs clap but, on any parse error, stashes the raw
//! argv. `execute` then either issues the reqwest request or re-execs the
//! system `curl` with the original argv. See `SleepCommand` in pi-shell for the
//! `Command` trait shape.

use std::future::Future;
use std::io::Write as _;
use std::time::Duration;

use brush_core::{ExecutionContext, ExecutionExitCode, ExecutionResult, builtins};
use clap::Parser;

/// Supported curl flag subset.
///
/// `trailing` is a catch-all that absorbs any unknown positional/flag args clap
/// doesn't recognise, so `new` never hard-fails on unsupported flags; instead we
/// fall back to the system curl (see [`CurlCommand::new`]).
#[derive(Parser, Debug)]
#[command(name = "curl", disable_help_flag = true, disable_version_flag = true)]
struct CurlCommand {
    /// `-X, --request <METHOD>`: HTTP method override.
    #[arg(short = 'X', long = "request")]
    method: Option<String>,

    /// `-H, --header <LINE>`: request header(s). Repeatable.
    #[arg(short = 'H', long = "header")]
    headers: Vec<String>,

    /// `-d, --data <DATA>` / `--data-raw` / `--data-binary`: request body,
    /// repeatable; values join with `&` (curl semantics).
    #[arg(short = 'd', long = "data", long = "data-raw", long = "data-binary")]
    data: Vec<String>,

    /// `-o, --output <FILE>`: write body to file instead of stdout.
    #[arg(short = 'o', long = "output")]
    output: Option<String>,

    /// `-L, --location`: follow redirects.
    #[arg(short = 'L', long = "location")]
    follow: bool,

    /// `-i, --include`: include response status line + headers in output.
    #[arg(short = 'i', long = "include")]
    include_headers: bool,

    /// `-s, --silent`: accepted (we never render a progress meter anyway).
    #[arg(short = 's', long = "silent", action = clap::ArgAction::SetTrue)]
    silent: bool,

    /// `-S, --show-error`: accepted for compatibility.
    #[arg(short = 'S', long = "show-error", action = clap::ArgAction::SetTrue)]
    show_error: bool,

    /// `--max-time <SECONDS>`: overall transfer timeout.
    #[arg(long = "max-time", value_name = "SECONDS")]
    max_time: Option<u64>,

    /// `-u, --user <USER[:PASS]>`: basic auth credentials.
    #[arg(short = 'u', long = "user", value_name = "USER[:PASS]")]
    user: Option<String>,

    /// Catch-all positional tail. curl's URL is a bare positional, but clap
    /// can't have both a named positional and a `trailing_var_arg` catch-all at
    /// the same index, so we absorb the URL *and* any unknown args here and
    /// separate them in `execute`: the URL is the first trailing element that
    /// looks like a URL (starts with a scheme or is an absolute path); anything
    /// else ⇒ fall back to the system curl.
    #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
    trailing: Vec<String>,

    /// Set by `new` to the original argv (argv[0]="curl" excluded) so the
    /// fallback path can re-exec curl faithfully. Not parsed from the cmdline.
    #[arg(skip)]
    raw_argv: Vec<String>,
}

impl CurlCommand {
    /// Extract the URL from the trailing tail, if there's exactly one
    /// URL-shaped value and no stray args. Returns `None` when the tail is
    /// ambiguous (multiple positionals, or an unrecognised flag sneaked in),
    /// which triggers a fallback to the system curl.
    fn extract_url(&self) -> Option<String> {
        let positionals: Vec<&String> = self
            .trailing
            .iter()
            .filter(|s| !s.starts_with('-'))
            .collect();
        if positionals.len() == 1 && self.trailing.len() == positionals.len() {
            // Exactly one positional and nothing else unrecognised.
            Some(positionals[0].clone())
        } else {
            None
        }
    }
}

impl builtins::Command for CurlCommand {
    type Error = brush_core::Error;

    /// Override the default `new` so an unsupported flag doesn't abort the
    /// builtin before `execute` runs. On parse failure we reconstruct a struct
    /// with empty fields and the raw args in `raw_argv`, and rely on `execute`
    /// to fall back.
    fn new<I: IntoIterator<Item = String>>(args: I) -> Result<Self, clap::Error>
    where
        Self: Sized,
    {
        let raw: Vec<String> = args.into_iter().collect();
        match Self::try_parse_from(&raw) {
            Ok(mut parsed) => {
                parsed.raw_argv = raw;
                Ok(parsed)
            }
            // Parse failed (unknown long flag, bad value, etc.). Rather than
            // surfacing clap's error, defer to the system curl.
            Err(_) => Ok(Self {
                method: None,
                headers: Vec::new(),
                data: Vec::new(),
                output: None,
                follow: false,
                include_headers: false,
                silent: false,
                show_error: false,
                max_time: None,
                user: None,
                trailing: Vec::new(),
                raw_argv: raw,
            }),
        }
    }

    fn execute<SE: brush_core::ShellExtensions>(
        &self,
        context: ExecutionContext<'_, SE>,
    ) -> impl Future<Output = Result<ExecutionResult, brush_core::Error>> + Send {
        let this = CurlCommand {
            method: self.method.clone(),
            headers: self.headers.clone(),
            data: self.data.clone(),
            output: self.output.clone(),
            follow: self.follow,
            include_headers: self.include_headers,
            silent: self.silent,
            show_error: self.show_error,
            max_time: self.max_time,
            user: self.user.clone(),
            trailing: self.trailing.clone(),
            raw_argv: self.raw_argv.clone(),
        };
        async move {
            // Try to recover a single URL from the trailing tail. If we can't
            // (stray args, unknown flags, no URL), defer to the system curl.
            let Some(url) = this.extract_url() else {
                return exec_system_curl(&context, &this.raw_argv).await;
            };
            run_reqwest(&context, &this, &url).await
        }
    }
}

/// Race a future against the shell's cancel token. If the token fires first
/// (shell timeout/abort), returns `Err(())` so the caller can surface an
/// interrupted exit code (130) instead of waiting for the request to complete.
/// With no token configured, the future just runs to completion.
async fn race_cancel<F, T>(
    context: &ExecutionContext<'_, impl brush_core::ShellExtensions>,
    fut: F,
) -> Result<T, ()>
where
    F: std::future::Future<Output = T>,
{
    match context.cancel_token() {
        Some(token) => {
            tokio::pin!(fut);
            tokio::select! {
                biased;
                () = token.cancelled() => Err(()),
                v = &mut fut => Ok(v),
            }
        }
        None => Ok(fut.await),
    }
}

/// Issue the request via reqwest and stream the response to the builtin's
/// stdout/stderr/files.
async fn run_reqwest<SE: brush_core::ShellExtensions>(
    context: &ExecutionContext<'_, SE>,
    this: &CurlCommand,
    url: &str,
) -> Result<ExecutionResult, brush_core::Error> {
    let mut stderr = context.stderr();

    // Connect-timeout is configured on the client builder (per-request only
    // supports a total timeout); overall max-time goes on the request.
    let mut client_builder = reqwest::Client::builder().redirect(if this.follow {
        reqwest::redirect::Policy::default()
    } else {
        reqwest::redirect::Policy::none()
    });
    // curl's --max-time is the whole transfer; apply it as the request timeout
    // below. There's no per-request connect-timeout in this reqwest version, so
    // we leave connect behavior at the client default.
    let _ = &mut client_builder;
    let client = match client_builder.build() {
        Ok(c) => c,
        Err(e) => {
            let _ = writeln!(stderr, "curl: failed to build client: {e}");
            return Ok(ExecutionResult::new(1));
        }
    };

    // Method: explicit `-X` wins; presence of `-d` defaults to POST (curl).
    let method = this
        .method
        .as_deref()
        .map(str::to_ascii_uppercase)
        .unwrap_or_else(|| if this.data.is_empty() { "GET".to_string() } else { "POST".to_string() });
    let method = match reqwest::Method::from_bytes(method.as_bytes()) {
        Ok(m) => m,
        Err(e) => {
            let _ = writeln!(stderr, "curl: invalid method {method:?}: {e}");
            return Ok(ExecutionResult::new(1));
        }
    };

    let mut req = client.request(method, url);

    if let Some(secs) = this.max_time {
        req = req.timeout(Duration::from_secs(secs));
    }

    if let Some(creds) = this.user.as_deref() {
        req = req.header(reqwest::header::AUTHORIZATION, basic_auth_header(creds));
    }

    // Track whether caller set Content-Type so the -d default only applies when
    // they didn't.
    let mut explicit_content_type = false;
    for header in &this.headers {
        let Some((name, value)) = header.split_once(':') else {
            let _ = writeln!(stderr, "curl: malformed header: {header}");
            return Ok(ExecutionResult::new(1));
        };
        let name = name.trim();
        let value = value.trim();
        if name.eq_ignore_ascii_case("content-type") {
            explicit_content_type = true;
        }
        match reqwest::header::HeaderName::from_bytes(name.as_bytes()) {
            Ok(n) => match reqwest::header::HeaderValue::from_str(value) {
                Ok(v) => req = req.header(n, v),
                Err(e) => {
                    let _ = writeln!(stderr, "curl: invalid header value for {name}: {e}");
                    return Ok(ExecutionResult::new(1));
                }
            },
            Err(e) => {
                let _ = writeln!(stderr, "curl: invalid header name {name:?}: {e}");
                return Ok(ExecutionResult::new(1));
            }
        }
    }

    if !this.data.is_empty() {
        let body = this.data.join("&");
        if !explicit_content_type {
            req = req.header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            );
        }
        req = req.body(body);
    }

    let response = match race_cancel(context, req.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            let _ = writeln!(stderr, "curl: {e}");
            return Ok(ExecutionResult::new(1));
        }
        // Shell cancel (timeout/abort) fired mid-request. The reqwest future is
        // dropped here, aborting the in-flight HTTP connection.
        Err(()) => return Ok(ExecutionExitCode::Interrupted.into()),
    };

    let status = response.status();

    // `-i`: emit status line + response headers, like curl.
    if this.include_headers {
        let mut stdout = context.stdout();
        let _ = writeln!(
            stdout,
            "{:?} {} {}",
            response.version(),
            status.as_u16(),
            status.canonical_reason().unwrap_or("")
        );
        for (name, value) in response.headers() {
            let _ = writeln!(stdout, "{}: {}", name, value.to_str().unwrap_or("<binary>"));
        }
        let _ = writeln!(stdout);
    }

    let bytes = match race_cancel(context, response.bytes()).await {
        Ok(Ok(b)) => b,
        Ok(Err(e)) => {
            let _ = writeln!(stderr, "curl: failed reading body: {e}");
            return Ok(ExecutionResult::new(1));
        }
        // Shell cancel mid-download (large body). Drop aborts the stream.
        Err(()) => return Ok(ExecutionExitCode::Interrupted.into()),
    };

    if let Some(path) = this.output.as_deref() {
        if let Err(e) = std::fs::write(path, &bytes) {
            let _ = writeln!(stderr, "curl: failed to write {path}: {e}");
            return Ok(ExecutionResult::new(1));
        }
    } else {
        let mut stdout = context.stdout();
        let _ = stdout.write_all(&bytes);
    }

    // curl maps HTTP status to exit code 0 on 2xx, non-zero (22) otherwise.
    Ok(ExecutionResult::new(if status.is_success() { 0 } else { 22 }))
}

/// Build the `Authorization: Basic ...` header value for `-u user[:pass]`.
fn basic_auth_header(creds: &str) -> String {
    use base64::Engine as _;
    let (user, pass) = creds.split_once(':').unwrap_or((creds, ""));
    let token = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
    format!("Basic {token}")
}

/// Hand the original argv to the real `curl` binary. We wire stdout/stderr to
/// the builtin's streams via brush's command composer so redirects/pipes set up
/// by the shell are honoured, then run it through a `tokio::process::Child` so
/// the runtime isn't blocked while curl runs.
async fn exec_system_curl<SE: brush_core::ShellExtensions>(
    context: &ExecutionContext<'_, SE>,
    raw_argv: &[String],
) -> Result<ExecutionResult, brush_core::Error> {
    let args: Vec<&str> = raw_argv.iter().map(String::as_str).collect();
    let std_cmd = brush_core::commands::compose_std_command(
        context,
        "curl",
        "curl",
        &args,
        false,
    )?;

    // Convert the blocking std::process::Command into an async
    // tokio::process::Command. `std::process::Command` → `tokio` is done by
    // reconstructing via the same program/args; we can't move the std Command
    // directly, so re-derive the pieces.
    let mut tokio_cmd = tokio::process::Command::from(std_cmd);
    tokio_cmd.stdin(std::process::Stdio::null());

    // Spawn (rather than `status()`) so we hold a `Child` we can kill on shell
    // cancel — the fork's cancel token can't reach an external process, so we
    // race the wait against `cancel_token.cancelled()` and kill on abort.
    let mut child = match tokio_cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let mut stderr = context.stderr();
            let _ = writeln!(stderr, "curl: {e}");
            return Ok(ExecutionResult::new(127));
        }
    };

    // Capture the child's PID (a Copy value) before borrowing `child` in the
    // wait future, so the cancel arm can SIGKILL it without a borrow conflict.
    let pid = child.id();
    let wait = child.wait();
    let status = match context.cancel_token() {
        Some(token) => {
            tokio::pin!(wait);
            tokio::select! {
                biased;
                () = token.cancelled() => {
                    // Best-effort SIGKILL so the system curl doesn't outlive the
                    // shell cancel. We use the raw PID + libc::kill to avoid the
                    // borrow conflict with the pinned `wait` future; the child is
                    // reaped by tokio when it exits. This is unix-only, like the
                    // rest of the cancel-token plumbing.
                    #[cfg(unix)]
                    if let Some(pid) = pid {
                        unsafe { libc::kill(pid as i32, libc::SIGKILL); }
                    }
                    return Ok(ExecutionExitCode::Interrupted.into());
                }
                s = &mut wait => s,
            }
        }
        None => wait.await,
    };

    match status {
        Ok(status) => Ok(ExecutionResult::from(std::process::Output {
            status,
            stdout: Vec::new(),
            stderr: Vec::new(),
        })),
        Err(e) => {
            let mut stderr = context.stderr();
            let _ = writeln!(stderr, "curl: {e}");
            Ok(ExecutionResult::new(127))
        }
    }
}

/// Register the `curl` builtin against a brush shell being built.
///
/// Exposed so [`crate::env::RealEnv`] can install it next to the default
/// builtins without reaching into private clap plumbing.
pub fn registration<SE: brush_core::ShellExtensions>() -> builtins::Registration<SE> {
    builtins::builtin::<CurlCommand, SE>()
}
