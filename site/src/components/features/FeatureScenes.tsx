// Three of the four feature cards, each one Stage scene that tells one thing.
// The product's own parts (top bar, icons, preview card) are
// drawn as the extension draws them: the icons by icons/icons.tsx, the
// sayings as mirrored in demo/engine.js.
import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
// Parts imported one by one: the kit's index would also pull in phone and
// message styles this page never uses.
import {Stage} from '../stageshow/stage';
import {Bar} from '../stageshow/window';
import type {Act} from '../stageshow/act';
import {BarIcon, DesktopIcon, type Mark, type Move} from '../icons/icons';
import {SAYINGS} from '../demo/engine.js';
import './features.css';

type Agent = 'claude' | 'opencode';
type St = 'working' | 'waiting' | 'completed' | 'error' | 'idle';

const W = 512;
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The stage is as wide as its card, so a scene always runs off the card's own
 * edges. Below 340px the whole scene steps down in size instead. */
function Fit({children}: {children: (width: number, compact: {below: number; width: number}) => ReactNode}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(W);
  useIsoLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={box}>{children(w, {below: 420, width: Math.max(w, 340)})}</div>;
}

// ---------- shared GNOME parts ----------

function Tray() {
  return (
    <span className="fx-tray" aria-hidden="true">
      <svg viewBox="0 0 16 16"><path d="M8 3c2.5 0 4.7 1 6.3 2.6l-1.2 1.2A7.2 7.2 0 0 0 8 4.7 7.2 7.2 0 0 0 2.9 6.8L1.7 5.6A8.9 8.9 0 0 1 8 3Zm0 3.4c1.6 0 3 .6 4.1 1.7l-1.2 1.2A4 4 0 0 0 8 8.1a4 4 0 0 0-2.9 1.2L3.9 8.1A5.8 5.8 0 0 1 8 6.4Zm0 3.3c.7 0 1.3.3 1.8.7L8 12.2l-1.8-1.8c.5-.4 1.1-.7 1.8-.7Z" /></svg>
      <svg viewBox="0 0 16 16"><path d="M2 6h2.5L8 3v10L4.5 10H2V6Zm8.2-.9a4 4 0 0 1 0 5.8l-.9-.9a2.8 2.8 0 0 0 0-4l.9-.9Z" /></svg>
      <svg viewBox="0 0 16 16"><path d="M7.3 1.5h1.4V8H7.3V1.5ZM4.3 3.6l1 1a4.3 4.3 0 1 0 5.4 0l1-1a5.7 5.7 0 1 1-7.4 0Z" /></svg>
    </span>
  );
}

// The sign and the motion for each state. Without a sign the dot shows.
const MARK: Record<St, Mark> = {working: null, waiting: 'approval', error: 'error', completed: 'done', idle: null};
const MOVE: Record<St, Move> = {working: 'work', waiting: 'ask', error: 'attention', completed: 'attention', idle: 'none'};
const PROVIDER: Record<Agent, string> = {claude: 'claude-code', opencode: 'opencode'};

/** An icon in the top bar. */
function PanelIcon({agent, st, target}: {agent: Agent; st: St; target?: string}) {
  return (
    <span className={`fx-pi is-${st}`} data-target={target}>
      <BarIcon provider={PROVIDER[agent]} mark={MARK[st]} move={MOVE[st]} />
    </span>
  );
}

/** A terminal window as filler: GNOME header bar, tabs, a few quiet lines. */
function TermFiller({style, lines = [70, 52, 84, 46, 62], title}: {style: React.CSSProperties; lines?: number[]; title?: string}) {
  return (
    <div className="fx-win" style={style} aria-hidden="true">
      <div className="fx-win-head">{title ? <span className="fx-win-title">{title}</span> : <Bar w={64} h={6} tone={3} />}</div>
      <div className="fx-win-body">
        {lines.map((w, i) => <Bar key={i} w={`${w}%` as unknown as number} h={5} r={3} style={{background: i === 0 ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.14)'}} />)}
      </div>
    </div>
  );
}

function Bubble({show, children, className}: {show: boolean; children: ReactNode; className?: string}) {
  return <span className={`fx-bubble${className ? ` ${className}` : ''}`} data-show={show || undefined} aria-hidden="true">{children}</span>;
}

// ---------- 1. Every agent, at a glance ----------
// Close-up of the top bar's right end: two agents move through their
// states on their own. One saying at a time, under the icon that said it.

type GlanceS = {claude: St; opencode: St; say: Agent | null; textC: string; textO: string};
const glanceStart: GlanceS = {claude: 'working', opencode: 'working', say: null, textC: SAYINGS.waiting, textO: SAYINGS.completed};

async function glanceScript(a: Act<GlanceS>) {
  await a.wait(1400);
  await a.set({claude: 'waiting', textC: SAYINGS.waiting, say: 'claude'});
  await a.wait(2600);
  await a.set({say: null});
  await a.wait(500);
  await a.set({claude: 'working'});
  await a.wait(900);
  await a.set({opencode: 'completed', say: 'opencode'});
  await a.wait(2400);
  await a.set({say: null});
  await a.wait(400);
  await a.set({textC: SAYINGS.error});
  await a.set({claude: 'error', say: 'claude'});
  await a.wait(2600);
  await a.set({say: null});
  await a.wait(500);
  // Both pick up their next task: the bar is back where it began.
  await a.set({claude: 'working', opencode: 'working', textC: SAYINGS.waiting});
  await a.wait(700);
}

export function GlanceScene() {
  return (
    <Fit>{(width, compact) => (
    <Stage width={width} height={236} compact={{...compact, height: 236}} initial={glanceStart}
      poster={{...glanceStart, claude: 'waiting', say: 'claude'}} script={glanceScript} className="fx fx-glance">
      {(s) => (
        <div className="fx-desk fx-desk-tr">
          <div className="fx-bar">
            <span className="fx-ws" aria-hidden="true"><i /><i /><i /></span>
            <span className="fx-bar-right">
              <span className="fx-anchor">
                <PanelIcon agent="claude" st={s.claude} />
                <Bubble show={s.say === 'claude'}>{s.textC}</Bubble>
              </span>
              <span className="fx-anchor">
                <PanelIcon agent="opencode" st={s.opencode} />
                <Bubble show={s.say === 'opencode'}>{s.textO}</Bubble>
              </span>
              <Tray />
            </span>
          </div>
          <TermFiller style={{right: 150, top: 64, width: 280, height: 220}} lines={[72, 50, 84, 40]} />
        </div>
      )}
    </Stage>
    )}</Fit>
  );
}

// ---------- 2. See the question, jump to it ----------
// A still, close up: the card hangs from the icon that opened it, the
// question in the middle, the cursor on Open in Terminal.

export function QuestionScene({base = '/'}: {base?: string}) {
  return (
    <Fit>{(width, compact) => (
    <Stage width={width} height={298} compact={{...compact, height: 298}} initial={{}} cursor={{at: {at: 'q-open', x: 0.62, y: 0.62}, style: 'arrow', still: true}}
      hover={['q-open']} className="fx fx-question">
      {() => (
        <div className="fx-desk fx-desk-tr">
          <div className="fx-bar">
            <span className="fx-ws" aria-hidden="true"><i /><i /><i /></span>
            <span className="fx-bar-right">
              <PanelIcon agent="claude" st="waiting" target="q-icon" />
              <PanelIcon agent="opencode" st="working" />
              <Tray />
            </span>
          </div>
          <TermFiller style={{right: 200, top: 64, width: 300, height: 260}} lines={[60, 44, 76]} />
          <span className="fx-notch" aria-hidden="true" />
          <div className="fx-card">
            <div className="fx-card-head">
              <img src={`${base}logos/claude-code.svg`} alt="" width="28" height="28" />
              <span className="fx-card-title"><b>Claude Code</b><small>auth-service</small></span>
              <span className="fx-chip is-waiting">Waiting</span>
            </div>
            <div className="fx-card-q">Allow edit to src/auth/session.ts?</div>
            <div className="fx-card-actions">
              <span className="fx-btn fx-btn-main" data-target="q-open" data-cursor="pointer">Open in Terminal</span>
              <span className="fx-btn">Dismiss</span>
            </div>
          </div>
        </div>
      )}
    </Stage>
    )}</Fit>
  );
}

// ---------- 4. They live on your desktop too ----------
// OpenCode roams; the cursor drags Claude Code to a spot and it stays there
// (parked). It finishes and says so; a double click lets it roam again.

type P = {x: number; y: number};
type TileS = {claude: P; opencode: P; parked: boolean; claudeSt: St; say: boolean; slow: boolean};
const HOME = {claude: {x: 120, y: 64}, opencode: {x: 30, y: 150}};
const DESK_TL = {x: 24, y: 24}; // .fx-desk-tl's offset in the stage
const tileStart: TileS = {claude: HOME.claude, opencode: HOME.opencode, parked: false, claudeSt: 'working', say: false, slow: true};

async function tileScript(a: Act<TileS>) {
  const park = {x: 150, y: 152};
  await a.set({opencode: {x: 34, y: 62}}); // roaming
  await a.wait(900);
  // Pick up Claude Code by its face and drop it in the corner.
  const r = a.rect('tile-claude');
  const grab = {x: r.x + r.width / 2, y: r.y + r.height / 2};
  await a.move(grab);
  await a.wait(150);
  const off = {x: grab.x - a.rect('tile-claude').x, y: grab.y - a.rect('tile-claude').y};
  await a.set({slow: false});
  await a.drag({x: park.x + DESK_TL.x + off.x, y: park.y + DESK_TL.y + off.y}, (at) => a.put({claude: {x: at.x - off.x - DESK_TL.x, y: at.y - off.y - DESK_TL.y}}));
  await a.set({parked: true, slow: true});
  await a.move({x: 380, y: 60});
  await a.set({opencode: {x: 48, y: 96}});
  await a.wait(900);
  await a.set({claudeSt: 'completed', say: true});
  await a.wait(2400);
  await a.set({say: false});
  await a.wait(300);
  // A double click frees it; both roam back to where the loop began.
  await a.click('tile-claude', {double: true});
  await a.set({parked: false, claudeSt: 'working', claude: HOME.claude, opencode: HOME.opencode});
  await a.move({x: 380, y: 60});
  await a.wait(2200);
}

export function TileScene() {
  return (
    <Fit>{(width, compact) => (
    <Stage width={width} height={236} compact={{...compact, height: 236}} initial={tileStart}
      poster={{...tileStart, claude: {x: 150, y: 152}, opencode: {x: 60, y: 90}, parked: true, claudeSt: 'completed', say: true}}
      script={tileScript} cursor={{at: {x: 380, y: 60}, style: 'arrow'}} className="fx fx-tiles">
      {(s) => (
        <div className="fx-desk fx-desk-tl">
          <div className="fx-bar">
            <span className="fx-ws" aria-hidden="true"><i /><i /><i /></span>
          </div>
          <span className={`fx-tile is-${s.claudeSt}`} data-target="tile-claude" data-cursor="open" data-slow={s.slow || undefined}
            style={{transform: `translate(${s.claude.x}px, ${s.claude.y}px)`}}>
            <DesktopIcon provider="claude-code" mark={MARK[s.claudeSt]} move={MOVE[s.claudeSt]} />
            <Bubble show={s.say} className="fx-bubble-tile">{SAYINGS.completed}</Bubble>
          </span>
          <span className="fx-tile is-working" data-slow style={{transform: `translate(${s.opencode.x}px, ${s.opencode.y}px)`}}>
            <DesktopIcon provider="opencode" mark={null} move="work" />
          </span>
        </div>
      )}
    </Stage>
    )}</Fit>
  );
}
