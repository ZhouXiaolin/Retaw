// The cursive "R" brand mark — Cormorant Garamond italic in coral. DESIGN.md
// keeps the serif display at weight 400 with negative tracking; the brand mark
// honours the same rule.
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <span
      className="font-display select-none leading-none"
      style={{
        fontSize: size,
        lineHeight: 1,
        color: "var(--color-primary)",
        fontStyle: "italic",
        fontWeight: 400,
      }}
      aria-label="Retaw"
    >
      R
    </span>
  );
}
