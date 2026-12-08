// Original SoConvenient artwork, drawn for this project (see ASSETS.md). Decorative only.

/** The doorstep: where a job gets done and where the shopping arrives. */
export function DoorstepArt() {
  return (
    <svg viewBox="0 0 480 420" role="img" aria-label="A front door with a bag of shopping and a toolbox on the step" focusable="false">
      {/* door surround and fanlight */}
      <rect x="146" y="40" width="188" height="316" fill="#e7e7e2" />
      <rect x="158" y="52" width="164" height="42" fill="#d3e6dc" />
      <path d="M240 52v42M199 52v42M281 52v42" stroke="#e7e7e2" strokeWidth="4" />
      {/* door */}
      <rect x="158" y="104" width="164" height="252" fill="#0e5a43" />
      <g fill="#0b4d39">
        <rect x="174" y="122" width="58" height="92" />
        <rect x="248" y="122" width="58" height="92" />
        <rect x="174" y="252" width="58" height="88" />
        <rect x="248" y="252" width="58" height="88" />
      </g>
      <rect x="212" y="227" width="56" height="11" rx="2" fill="#d9a441" />
      <rect x="220" y="231" width="40" height="3" rx="1.500" fill="#0b4d39" />
      <circle cx="304" cy="233" r="6.500" fill="#d9a441" />
      {/* wall lamp */}
      <path d="M352 92h22" stroke="#14171a" strokeWidth="3" strokeLinecap="round" />
      <path d="M362 96h20l-3 30h-14z" fill="#14171a" />
      <path d="M366 102h12l-2 20h-8z" fill="#f2c865" />
      {/* steps and ground */}
      <rect x="104" y="356" width="292" height="16" fill="#dcdcd5" />
      <rect x="80" y="372" width="340" height="16" fill="#cbcbc3" />
      <path d="M20 388h440" stroke="#14171a" strokeWidth="2" strokeLinecap="round" />
      {/* plant */}
      <g>
        <path d="M58 318c-20-14-30-36-28-58 20 10 30 32 28 58z" fill="#2f8f6b" />
        <path d="M62 318c20-16 30-38 28-60-20 10-30 34-28 60z" fill="#2f8f6b" />
        <path d="M60 320c-14-30-14-62 0-88 14 26 14 58 0 88z" fill="#0e5a43" />
        <rect x="32" y="316" width="56" height="11" rx="2" fill="#14171a" />
        <path d="M37 327h46l-6 61H43z" fill="#2a2f34" />
      </g>
      {/* shopping bag: contents first, then the bag in front */}
      <g>
        <rect x="383" y="232" width="15" height="72" rx="7.500" transform="rotate(13 390 268)" fill="#e0ad55" />
        <path d="M386 248l9 4M384 262l9 4M382 276l9 4" stroke="#c48f3a" strokeWidth="2" strokeLinecap="round" />
        <circle cx="352" cy="282" r="13" fill="#2f8f6b" />
        <circle cx="366" cy="274" r="12" fill="#3f9c74" />
        <circle cx="343" cy="290" r="9" fill="#3f9c74" />
        <rect x="352" y="250" width="5" height="26" rx="2.500" fill="#2f8f6b" />
        <path d="M336 292h66l4 64h-74z" fill="#dcbd90" />
        <path d="M402 292l4 64h8l-2-58z" fill="#c6a474" />
        <path d="M352 304c0-17 34-17 34 0" fill="none" stroke="#a98755" strokeWidth="3" strokeLinecap="round" />
      </g>
      {/* toolbox */}
      <g>
        <path d="M140 316v-11a4 4 0 0 1 4-4h28a4 4 0 0 1 4 4v11" fill="none" stroke="#14171a" strokeWidth="4" strokeLinecap="round" />
        <rect x="114" y="316" width="88" height="40" rx="3" fill="#c8693c" />
        <rect x="114" y="316" width="88" height="13" rx="3" fill="#ad5630" />
        <rect x="134" y="323" width="9" height="12" rx="1.500" fill="#f3e3c2" />
        <rect x="173" y="323" width="9" height="12" rx="1.500" fill="#f3e3c2" />
      </g>
    </svg>
  );
}
