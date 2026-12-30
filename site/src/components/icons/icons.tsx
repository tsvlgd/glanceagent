// The two icons of an agent, as the extension draws them: in the top bar the
// logo over its dot, or in a coloured capsule with a sign (lib/ui/mark.js), and
// on the desktop the outlined logo with a round sign on its corner
// (lib/ui/indicators.js). Sizes, places, colours and signs come from lib/core.
import type {CSSProperties, ReactNode} from 'react';
import {capsulePlaces, plainPlaces, signX, sizesFor} from '@glance-core/barsize.js';
import {SIGNS, glyphSvg, outlinedLogo, ringedSignSvg} from '@glance-core/markart.js';
import claudeSvg from '@glance-icons/claude-code.svg?raw';
import opencodeSvg from '@glance-icons/opencode.svg?raw';
import './icons.css';

export type Mark = 'approval' | 'question' | 'error' | 'done' | null;
export type Move = 'work' | 'ask' | 'attention' | 'none';

const image = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
const LOGOS: Record<string, string> = {'claude-code': claudeSvg, opencode: opencodeSvg};
const each = (names: string[], draw: (name: string) => string) => Object.fromEntries(names.map((n) => [n, image(draw(n))]));
const LOGO = each(Object.keys(LOGOS), (p) => LOGOS[p]);
const OUTLINED = each(Object.keys(LOGOS), (p) => outlinedLogo(LOGOS[p]));
const GLYPH = each(Object.keys(SIGNS), glyphSvg);
const BADGE = each(Object.keys(SIGNS), ringedSignSvg);

// A bar 40 high, where the logo is 28.
const BAR = sizesFor(40);
const PLAIN = plainPlaces(BAR), OPEN = capsulePlaces(BAR);

// --u is one pixel of the extension (icons.css).
const u = (n: number) => `calc(${n} * var(--u))`;
const box = (left: number, top: number, width: number, height = width): CSSProperties =>
  ({left: u(left), top: u(top), width: u(width), height: u(height)});

function Moving({move, step, hop, children}: {move: Move; step: number; hop: number; children: ReactNode}) {
  return <span className={`gi-move gi-${move}`} style={{'--step': u(step), '--hop': u(hop)} as CSSProperties}>{children}</span>;
}

export function BarIcon({provider, mark, move}: {provider: string; mark: Mark; move: Move}) {
  const at = mark ? OPEN : PLAIN;
  const plate = at.logoX + (at.logo - BAR.plate) / 2;
  return (
    <span className="gi-bar" data-open={mark ? '' : undefined} style={{width: u(at.width), height: u(BAR.bar)}}>
      <Moving move={move} step={BAR.step} hop={BAR.hop}>
        <i className="gi-capsule" style={{...box(0, BAR.capsuleTop, at.width, BAR.capsule), background: mark ? (SIGNS as any)[mark].colour : undefined}} />
        <i className="gi-plate" style={box(plate, at.logoY + (at.logo - BAR.plate) / 2, BAR.plate)} />
        <img className="gi-logo" src={LOGO[provider]} alt="" style={box(at.logoX, at.logoY, at.logo)} />
        {mark && <img className="gi-sign" src={GLYPH[mark]} alt="" style={box(signX(BAR), BAR.capsuleTop + (BAR.capsule - BAR.sign) / 2, BAR.sign)} />}
      </Moving>
      <i className="dot gi-dot" style={box((BAR.logo - BAR.dot) / 2, BAR.dotTop, BAR.dot)} />
    </span>
  );
}

// The size of a desktop icon in the settings as they come, and its sign as in TileMark.
const DESK = 54, DESK_SIGN = Math.round(DESK * 0.66), DESK_OUT = Math.round(DESK * 0.08);

export function DesktopIcon({provider, mark, move}: {provider: string; mark: Mark; move: Move}) {
  return (
    <span className="gi-desk">
      <Moving move={move} step={4} hop={6}>
        <span className="gi-face" style={{width: u(DESK), height: u(DESK)}}>
          <img src={OUTLINED[provider]} alt="" style={box(0, 0, DESK)} />
          {mark && <img className="gi-sign" src={BADGE[mark]} alt="" style={box(DESK - DESK_SIGN + DESK_OUT, -DESK_OUT, DESK_SIGN)} />}
        </span>
      </Moving>
      <i className="dot" style={{width: u(6), height: u(6), opacity: mark ? 0 : 1}} />
    </span>
  );
}
