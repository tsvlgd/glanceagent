// The two icons of an agent, as the extension draws them: in the top bar the
// logo with a sign on its corner (lib/ui/mark.js), and on the desktop the same
// logo and sign on a square of glass (lib/ui/indicators.js). Sizes, places,
// colours and signs come from lib/core.
import type {CSSProperties, ReactNode} from 'react';
import {outFor, signFor, sizesFor, squareFor} from '@glance-core/barsize.js';
import {SIGNS, logoWithGap, ringedSignSvg, signSvg} from '@glance-core/markart.js';
import claudeSvg from '@glance-icons/claude-code.svg?raw';
import opencodeSvg from '@glance-icons/opencode.svg?raw';
import './icons.css';

export type Mark = 'approval' | 'question' | 'error' | 'done' | null;
export type Move = 'work' | 'ask' | 'attention' | 'none';

const image = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
const LOGOS: Record<string, string> = {'claude-code': claudeSvg, opencode: opencodeSvg};
const MARKS = Object.keys(SIGNS);
const each = (names: string[], draw: (name: string) => string) => Object.fromEntries(names.map((n) => [n, image(draw(n))]));

// A bar 40 high, where the logo is 36.
const BAR = sizesFor(40);
const OUT = outFor(BAR.logo);
const LOGO = each(Object.keys(LOGOS), (p) => LOGOS[p]);
// The logo with a gap where the sign lies, so that the bar shows through.
const GAPPED = Object.fromEntries(Object.keys(LOGOS).map((p) => [p, each(MARKS, (m) =>
  logoWithGap(LOGOS[p], m, {size: BAR.logo, x: BAR.signX, y: BAR.signY - BAR.top, sign: BAR.sign}))]));
const SIGN = each(MARKS, signSvg);
const RINGED = each(MARKS, ringedSignSvg);

// --u is one pixel of the extension (icons.css).
const u = (n: number) => `calc(${n} * var(--u))`;
const box = (left: number, top: number, width: number, height = width): CSSProperties =>
  ({left: u(left), top: u(top), width: u(width), height: u(height)});

function Moving({move, children}: {move: Move; children: ReactNode}) {
  return <span className={`gi-move gi-${move}`}>{children}</span>;
}

export function BarIcon({provider, mark, move}: {provider: string; mark: Mark; move: Move}) {
  return (
    <span className="gi-bar" style={{width: u(BAR.logo + OUT), height: u(BAR.bar)}}>
      <Moving move={move}>
        <img className="gi-logo" src={mark ? GAPPED[provider][mark] : LOGO[provider]} alt="" style={box(0, BAR.top, BAR.logo)} />
        {mark && <img className="gi-sign" src={SIGN[mark]} alt="" style={box(BAR.signX, BAR.signY, BAR.sign)} />}
      </Moving>
      {!mark && <i className="dot gi-dot" style={box(BAR.dotX, BAR.dotY, BAR.dot)} />}
    </span>
  );
}

// On the desktop the logo has the size it has in the bar, on a square of glass.
const SQUARE = squareFor(BAR.logo), DESK_SIGN = Math.round(signFor(BAR.logo) * 20 / 12);

export function DesktopIcon({provider, mark, move}: {provider: string; mark: Mark; move: Move}) {
  const inset = (SQUARE - BAR.logo) / 2;
  return (
    <span className="gi-desk">
      <Moving move={move}>
        <span className="gi-face" style={{width: u(SQUARE), height: u(SQUARE)}}>
          <img className="gi-logo" src={LOGO[provider]} alt="" style={box(inset, inset, BAR.logo)} />
          {mark && <img className="gi-sign" src={RINGED[mark]} alt="" style={box(SQUARE - DESK_SIGN + OUT, -OUT, DESK_SIGN)} />}
        </span>
      </Moving>
      <i className="dot" style={{width: u(6), height: u(6), opacity: mark ? 0 : 1}} />
    </span>
  );
}
