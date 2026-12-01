/** Thin fixed glass footer — same shape as the jira-board project's: a rounded pill inset from the
 *  screen edges (not a full-bleed bar), tagline left, a gradient "built by" badge right. */
export function Footer() {
  return (
    <footer className="fixed inset-x-2 bottom-2 z-30 flex h-9 items-center gap-3 rounded-xl border border-[var(--line)] px-4 text-[11px] text-[var(--muted)]">
      <span className="min-w-0 flex-1 truncate">
        PDF Unlocker Pro — fast, pattern-based PDF password recovery &amp; AES-256 locking.
      </span>

      <span className="hidden shrink-0 items-center gap-2 tabular-nums sm:flex">
        <span className="rounded border border-[var(--line)] px-1.5 py-[1px]">v6.2.0</span>
      </span>

      <a
        href="https://github.com/yo-sayantan/PDF_Unlocker_Pro"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-[3px] text-[11px] font-extrabold tracking-tight ring-1 ring-white/25 transition-[transform,filter] hover:scale-[1.07] hover:brightness-110"
        style={{
          color: '#ffffff',
          background: 'linear-gradient(135deg, #6366f1 0%, #7c3aed 55%, #a855f7 100%)',
          boxShadow: '0 2px 12px -2px rgba(124,58,237,0.6)',
        }}
        title="Built by Sayantan Biswas"
      >
        <span aria-hidden style={{ color: 'rgba(255,255,255,0.9)' }}>
          ✦
        </span>{' '}
        Built by Sayantan Biswas
      </a>
    </footer>
  )
}
