/** One node, drawn: a master as a stack that holds the data, a slave as a radar dish that polls, and an agent as a chip in a switch. */
export function NodeGlyph({ role }: { role: "standalone" | "master" | "slave" | "agent" }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {role === "agent" ? (
        <>
          <rect x="6" y="6" width="12" height="12" rx="2.4" />
          <circle cx="12" cy="12" r="2" />
          <path d="M9 6V3M15 6V3M9 21v-3M15 21v-3M6 9H3M6 15H3M21 9h-3M21 15h-3" />
        </>
      ) : role === "slave" ? (
        <>
          <circle cx="12" cy="12" r="2.2" />
          <path d="M7.5 16.5a6.4 6.4 0 0 1 0-9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.6 19.4a10.5 10.5 0 0 1 0-14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8" />
        </>
      ) : (
        <>
          <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" />
          <path d="M4.5 5.5v6.5c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V5.5M4.5 12v6.3c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V12" />
        </>
      )}
    </svg>
  );
}
