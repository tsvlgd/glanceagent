// The hero: a GNOME desktop where GlanceAgent runs on the extension's real
// core (lib/core, through DemoEngine). A Stage frames it and plays a cursor
// tour in which every click causes the next state; the moment the visitor
// touches anything the tour stands down and the same engine is theirs.
import {useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState} from 'react';
import {Stage} from '../stageshow/stage';
import {useReducedMotion} from '../stageshow/reduced-motion';
import type {Act} from '../stageshow/act';
import {AGENTS, CHECK_IMAGE, DemoEngine, LOG_LINES, SAYINGS, State, STATE_LABEL, agentOf, formatAgo, formatDuration, markFor, motionFor, signImage} from './engine.js';
import './demo.css';
import './hero.css';

type Provider = 'claude-code' | 'opencode';
type Card = {provider: Provider; from: 'bar' | 'tile'} | null;
type Mode = 'tour' | 'live';

// Sizes and places live in hero.css. The script only needs what it cannot ask
// the page for: the width below which the phone layout applies, and the card.
const PHONE_REM = 37.5;
const CARD_REM = 21.25;

function Motion({mode, token, amp, children}: {mode: string; token?: number; amp: number; children: React.ReactNode}) {
  // A new result (token) restarts its four hops; a question hops until it is answered.
  return <span className={`ga-m ga-m-${mode}`} style={{['--amp' as string]: `${amp}px`}} key={mode === 'attention' ? `a${token}` : mode}>{children}</span>;
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export default function HeroLive({base = '/'}: {base?: string}) {
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const engine = useRef<DemoEngine | null>(null);
  if (!engine.current) {
    engine.current = new DemoEngine();
    engine.current.tourOpening();
  }
  const e = engine.current;
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  const [card, setCard] = useState<Card>(null);
  const [tab, setTab] = useState<Provider>('opencode');
  const [winOpen, setWinOpen] = useState(true);
  const [toast, setToast] = useState<any>(null);
  const [bubbles, setBubbles] = useState<Record<string, string | null>>({});
  const [mode, setMode] = useState<Mode>('tour');
  const [run, setRun] = useState(0);
  const [announce, setAnnounce] = useState('');
  const [prompt, setPrompt] = useState('');

  // The desktop is as wide as its column, at real size: the stage gets the
  // measured width as its design width, so it never scales. Rem follows the
  // visitor's text size.
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({w: 1224, rem: 16, h: 472});
  useIsoLayoutEffect(() => {
    const el = host.current!;
    const measure = () => setSize((old) => {
      const next = {
        w: el.clientWidth,
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
        h: el.querySelector<HTMLElement>('.hl')?.offsetHeight || old.h,
      };
      return next.w === old.w && next.rem === old.rem && next.h === old.h ? old : next;
    });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lastStates = useRef<Record<string, string>>({});
  const bubbleTimers = useRef<Record<string, number>>({});
  const toastTimer = useRef(0);

  const say = useCallback((provider: string, text: string, ms = 2600) => {
    setBubbles((b) => ({...b, [provider]: text}));
    window.clearTimeout(bubbleTimers.current[provider]);
    bubbleTimers.current[provider] = window.setTimeout(() => setBubbles((b) => ({...b, [provider]: null})), ms);
  }, []);

  // Wire the engine after mount, so the server render stays pure.
  useEffect(() => {
    for (const [p, agg] of e.aggregates()) lastStates.current[p] = agg.state;
    e.onChange = () => {
      for (const [p, agg] of e.aggregates()) {
        if (lastStates.current[p] !== agg.state) {
          lastStates.current[p] = agg.state;
          if (!reducedRef.current && (SAYINGS as Record<string, string>)[agg.state] && !agg.acknowledged) say(p, (SAYINGS as Record<string, string>)[agg.state]);
          setAnnounce(`${agentOf(p).name}: ${(STATE_LABEL as Record<string, string>)[agg.state]}`);
        }
      }
      rerender();
    };
    e.onNotify = (n: any) => {
      if (reducedRef.current) return;
      setToast(n);
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 5200);
    };
    e.startClock();
    const tick = window.setInterval(rerender, 1000);
    return () => { window.clearInterval(tick); e.dispose(); };
  }, [e, say]);

  // Reduced motion: no tour; show the moment that tells the story on its own.
  useEffect(() => {
    if (!reduced) return;
    e.ask('claude-code');
    setCard({provider: 'claude-code', from: 'bar'});
  }, [reduced, e]);

  const openCard = useCallback((provider: Provider, from: 'bar' | 'tile' = 'bar') => {
    setToast(null); // the card says the same, and more
    setBubbles((b) => ({...b, [provider]: null}));
    setCard({provider, from});
  }, []);
  const dismiss = useCallback((provider: Provider) => { e.acknowledge(provider); setCard(null); }, [e]);
  const openTerminal = useCallback((provider: Provider) => {
    setCard(null);
    setTab(provider);
    setWinOpen(true);
    e.acknowledge(provider);
  }, [e]);
  const ui = {openCard, openTerminal, setTab};
  const uiRef = useRef(ui);
  uiRef.current = ui;

  // The tour. Every state change has a cause on screen: the agent asks on
  // its own, then the cursor opens the card, jumps to the terminal, approves
  // and goes back to its own tab, where it hears the agent finish.
  const tour = useCallback(async (a: Act<object>) => {
    const en = engine.current!;
    await a.wait(800);
    en.start('claude-code'); // works for a moment, then asks for approval on its own
    await a.wait(3200);
    await a.move('pi-claude-code');
    await a.wait(150);
    await a.click();
    uiRef.current.openCard('claude-code', 'bar');
    await a.wait(2300);
    await a.move('card-open');
    await a.click();
    uiRef.current.openTerminal('claude-code');
    await a.wait(800);
    await a.move('approve');
    await a.click();
    en.approve('claude-code');
    await a.wait(600);
    await a.move('tab-opencode');
    await a.click();
    uiRef.current.setTab('opencode');
    await a.move('rest');
    await a.wait(3800); // Claude Code finishes and says so; the payoff holds
  }, []);

  // Any touch, click or key inside the demo hands control to the visitor.
  const takeOver = (ev: React.SyntheticEvent) => {
    if ((ev.target as HTMLElement).closest?.('[data-tour-toggle]')) return;
    if (mode === 'tour') setMode('live');
  };
  const toggleTour = () => {
    if (mode === 'tour') return setMode('live');
    e.tourOpening({replaying: false});
    setCard(null);
    setWinOpen(true);
    setTab('opencode');
    setRun((n) => n + 1);
    setMode('tour');
  };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setCard(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const aggs = e.aggregates();
  const now = e.now();
  const logo = (a: {logo: string}) => `${base}${a.logo}`;
  const tabAgent = agentOf(tab);
  const tabSession = e.session(tab);
  const transcript = e.transcript.get(tab);

  const submitPrompt = (ev: React.FormEvent) => {
    ev.preventDefault();
    const text = prompt.trim() || tabAgent.task;
    e.start(tab, text.slice(0, 120));
    setPrompt('');
  };

  const touring = mode === 'tour' && !reduced;

  return (
    <div className="hl-host" ref={host} onPointerDownCapture={takeOver} onKeyDownCapture={takeOver}>
      <Stage
        key={run}
        width={size.w}
        height={size.h}
        compact={{below: PHONE_REM * size.rem, width: size.w, height: size.h}}
        initial={{}}
        poster={touring ? {} : undefined}
        script={touring ? tour : undefined}
        cursor={touring ? {at: 'rest', style: 'arrow', ripple: true} : undefined}
        className="ga hl"
      >
        {(_s, rect, layout) => {
          // The card hangs from the icon (or sits by the tile) that opened it,
          // and stays inside the desktop.
          const px = (rem: number) => rem * size.rem;
          const phone = layout === 'compact';
          const gut = px(phone ? 0.625 : 0.5);
          const cw = Math.min(px(CARD_REM), size.w - 2 * gut);
          const inside = (left: number) => Math.max(gut, Math.min(left, size.w - cw - gut));
          let cardBox: {left: number; top: number; notch: number | null} | null = null;
          if (card) {
            const r = rect(card.from === 'bar' ? `pi-${card.provider}` : `tile-${card.provider}`);
            const cx = r.x + r.width / 2;
            if (card.from === 'bar') {
              const left = inside(cx - cw / 2);
              cardBox = {left, top: px(2.625), notch: cx - left};
            } else if (phone) {
              cardBox = {left: inside(cx - cw / 2), top: r.y + r.height + px(0.5), notch: null};
            } else {
              const left = inside(cx > size.w / 2 ? r.x - cw - px(0.625) : r.x + r.width + px(0.625));
              cardBox = {left, top: Math.max(px(2.625), Math.min(r.y - 4, size.h - px(19))), notch: null};
            }
          }
          // A card can lie over the tiles. One that would stick out from under
          // it, or its saying, steps out of the way until the card closes.
          const covered = (provider: string) => {
            if (!cardBox || (card!.from === 'tile' && card!.provider === provider)) return false;
            const t = rect(`tile-${provider}`);
            const aside = px(2.5), above = px(2);
            return t.x + t.width + aside > cardBox.left && t.x - aside < cardBox.left + cw
              && t.y + t.height > cardBox.top && t.y - above < cardBox.top + px(18);
          };
          const cardAgent = card && agentOf(card.provider);
          const cardSession = card && e.session(card.provider);
          return (
            <>
              <div className="ga-desk" role="region" aria-label="GlanceAgent demo desktop">
                <div className="ga-bar">
                  <span className="ga-ws" aria-hidden="true"><i /><i /><i /></span>
                  <span className="ga-clock" aria-hidden="true">Tue 24 Nov&ensp;10:42</span>
                  <span className="ga-bar-right">
                    {AGENTS.map((a: any) => {
                      const agg = aggs.get(a.provider);
                      const st = agg?.state ?? 'idle';
                      const open = card?.provider === a.provider && card.from === 'bar';
                      const mark = markFor(agg);
                      return (
                        <button key={a.provider} type="button" data-target={`pi-${a.provider}`} data-cursor="pointer"
                          className={`ga-pi is-${st}${open ? ' is-open' : ''}${mark === 'done' ? ' is-done' : ''}`}
                          aria-label={`${a.name}: ${(STATE_LABEL as any)[st]}. Open preview`}
                          aria-expanded={open}
                          onClick={() => (open ? setCard(null) : openCard(a.provider, 'bar'))}>
                          <Motion mode={motionFor(agg)} token={agg?.attentionSince} amp={3}><img src={logo(a)} alt="" width="18" height="18" />{mark && mark !== 'done' && <img className="ga-sign" src={signImage(mark)} alt="" />}</Motion>
                          {mark === 'done' && <img className="ga-check" src={CHECK_IMAGE} alt="" />}
                          {!mark && <i className="dot" />}
                          {bubbles[a.provider] && <span className="ga-bubble ga-bubble-bar" aria-hidden="true">{bubbles[a.provider]}</span>}
                        </button>
                      );
                    })}
                    <span className="ga-tray" aria-hidden="true">
                      <svg viewBox="0 0 16 16"><path d="M8 3c2.5 0 4.7 1 6.3 2.6l-1.2 1.2A7.2 7.2 0 0 0 8 4.7 7.2 7.2 0 0 0 2.9 6.8L1.7 5.6A8.9 8.9 0 0 1 8 3Zm0 3.4c1.6 0 3 .6 4.1 1.7l-1.2 1.2A4 4 0 0 0 8 8.1a4 4 0 0 0-2.9 1.2L3.9 8.1A5.8 5.8 0 0 1 8 6.4Zm0 3.3c.7 0 1.3.3 1.8.7L8 12.2l-1.8-1.8c.5-.4 1.1-.7 1.8-.7Z" /></svg>
                      <svg viewBox="0 0 16 16"><path d="M2 6h2.5L8 3v10L4.5 10H2V6Zm8.2-.9a4 4 0 0 1 0 5.8l-.9-.9a2.8 2.8 0 0 0 0-4l.9-.9Z" /></svg>
                      <svg viewBox="0 0 16 16"><path d="M7.3 1.5h1.4V8H7.3V1.5ZM4.3 3.6l1 1a4.3 4.3 0 1 0 5.4 0l1-1a5.7 5.7 0 1 1-7.4 0Z" /></svg>
                    </span>
                  </span>
                </div>

                {AGENTS.map((a: any, i: number) => {
                  const agg = aggs.get(a.provider);
                  const st = agg?.state ?? 'idle';
                  const mark = markFor(agg);
                  return (
                    <button key={a.provider} type="button" data-target={`tile-${a.provider}`}
                      className={`ga-tile ga-tile-${i} is-${st}`} data-covered={covered(a.provider) || undefined}
                      aria-label={`${a.name} desktop tile: ${(STATE_LABEL as any)[st]}. Open preview`}
                      onClick={() => openCard(a.provider, 'tile')}>
                      <Motion mode={motionFor(agg)} token={agg?.attentionSince} amp={4}><span className="ga-tile-face"><img src={logo(a)} alt="" width="24" height="24" />{mark && <img className="ga-sign" src={signImage(mark)} alt="" />}</span></Motion>
                      <i className="dot" style={mark ? {visibility: 'hidden'} : undefined} />
                      {bubbles[a.provider] && <span className="ga-bubble ga-bubble-tile" aria-hidden="true">{bubbles[a.provider]}</span>}
                    </button>
                  );
                })}

                {winOpen ? (
                  <section className="ga-win" aria-label="Terminal">
                    <header className="ga-win-head">
                      <span className="ga-win-title">{tabAgent.project}</span>
                      <button type="button" className="ga-win-btn" aria-label="Minimize the terminal" onClick={() => setWinOpen(false)}>
                        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 11h8v1.5H4z" /></svg>
                      </button>
                    </header>
                    <div className="ga-tabs" role="tablist" aria-label="Terminal tabs">
                      {AGENTS.map((a: any) => (
                        <button key={a.provider} type="button" role="tab" aria-selected={tab === a.provider} data-target={`tab-${a.provider}`}
                          className={`ga-tab is-${e.session(a.provider)?.state ?? 'idle'}`} onClick={() => setTab(a.provider)}>
                          <i className="dot" />{a.project}<span className="ga-tab-agent">{a.name}</span>
                        </button>
                      ))}
                    </div>
                    <div className="ga-term" role="tabpanel">
                      <p className="ga-line ga-line-info">{tabAgent.name} · ~/code/{tabAgent.project}</p>
                      {transcript.map((l: any) => (
                        <p key={l.id} className={`ga-line ga-line-${l.type}`}>
                          {l.type === 'prompt' ? '› ' : l.type === 'tool' ? '● ' : ''}{l.text}
                        </p>
                      ))}
                      {tabSession?.state === State.WAITING && (
                        <div className="ga-ask">
                          <p>{tabSession.detail}</p>
                          <button type="button" className="ga-btn ga-btn-primary" data-target="approve" onClick={() => e.approve(tab)}>{tabAgent.ask.button}</button>
                        </div>
                      )}
                    </div>
                    <form className="ga-prompt" onSubmit={submitPrompt}>
                      <label className="visually-hidden" htmlFor="ga-prompt-input">Give {tabAgent.name} a task</label>
                      <span aria-hidden="true">›</span>
                      <input id="ga-prompt-input" value={prompt} maxLength={120} autoComplete="off"
                        placeholder={tabAgent.suggestions[1]} onChange={(ev) => setPrompt(ev.target.value)} />
                      <button type="submit" className="ga-btn">Run</button>
                    </form>
                  </section>
                ) : (
                  <button type="button" className="ga-btn ga-btn-primary ga-dock" onClick={() => setWinOpen(true)}>Show the terminal</button>
                )}
                <span data-target="rest" className="hl-rest" />
              </div>

              {toast && (
                <button type="button" className="ga-toast"
                  onClick={() => openCard(toast.provider, 'bar')}>
                  <span className="ga-toast-icon"><img src={logo(agentOf(toast.provider))} alt="" width="20" height="20" /></span>
                  <span><b>{toast.title}</b><small>{toast.body}</small></span>
                </button>
              )}

              {card && cardBox && cardBox.notch != null && (
                <span className="ga-notch" style={{left: cardBox.left + cardBox.notch - px(0.4375), top: cardBox.top - px(0.4375)}} aria-hidden="true" />
              )}
              {card && cardBox && cardSession && cardAgent && (
                <div className="ga-card" style={{left: cardBox.left, top: cardBox.top, width: cw}} role="dialog" aria-label={`${cardAgent.name} preview`}>
                  <div className="ga-card-head">
                    <span className="ga-card-tile"><img src={logo(cardAgent)} alt="" width="22" height="22" /></span>
                    <span className="ga-card-title">
                      <b>{cardAgent.name}</b>
                      <small className={`is-${cardSession.state}`}><i className="dot" />{cardAgent.project} · {formatAgo(now - cardSession.since)}</small>
                    </span>
                    <span className={`ga-chip is-${cardSession.state}`}>{(STATE_LABEL as any)[cardSession.state]}</span>
                  </div>
                  <p className="ga-card-current">
                    {cardSession.state === State.WORKING && cardSession.turnStartedAt
                      ? `${cardSession.detail} · ${formatDuration(now - cardSession.turnStartedAt)}`
                      : cardSession.detail || 'Ready'}
                  </p>
                  {cardSession.recent.length > 0 && (
                    <div className="ga-log">
                      {cardSession.recent.slice(-LOG_LINES).map((r: any, i: number) => (
                        <span key={i} className={`ga-log-${r.level}`}>{r.text.startsWith('›') ? r.text : `> ${r.text}`}</span>
                      ))}
                    </div>
                  )}
                  <div className="ga-card-actions">
                    <button type="button" className="ga-btn ga-btn-primary" data-target="card-open" onClick={() => openTerminal(card.provider)}>Open in Terminal</button>
                    <button type="button" className="ga-btn" onClick={() => dismiss(card.provider)}>Dismiss</button>
                  </div>
                </div>
              )}
            </>
          );
        }}
      </Stage>

      <div className="ga ga-controls">
        <div className="ga-tour">
          <p>{touring ? 'This plays on its own. Click anything to take over.' : 'Your turn. Click an icon or a button.'}</p>
          <button type="button" className="ga-btn" data-tour-toggle onClick={toggleTour}>{touring ? 'Pause' : 'Replay'}</button>
        </div>
        {AGENTS.map((a: any) => {
          const s = e.session(a.provider);
          const st = s?.state ?? 'idle';
          const busy = st === State.WORKING || st === State.WAITING;
          return (
            <div className="ga-row" key={a.provider}>
              <span className="ga-row-name"><span className="ga-row-logo"><img src={logo(a)} alt="" width="18" height="18" /></span>{a.name}<span className={`ga-chip is-${st}`}>{(STATE_LABEL as any)[st]}</span></span>
              <span className="ga-row-actions">
                <button type="button" className="ga-btn" onClick={() => { setTab(a.provider); e.start(a.provider); }}>Start a task</button>
                <button type="button" className="ga-btn" disabled={st !== State.WORKING} onClick={() => e.ask(a.provider)}>{a.provider === 'opencode' ? 'Ask a question' : 'Ask for approval'}</button>
                <button type="button" className="ga-btn" disabled={st !== State.WAITING} onClick={() => e.approve(a.provider)}>{a.ask.button}</button>
                <button type="button" className="ga-btn" disabled={!busy} onClick={() => e.finish(a.provider)}>Finish</button>
                <button type="button" className="ga-btn" disabled={!busy} onClick={() => e.fail(a.provider)}>Fail</button>
              </span>
            </div>
          );
        })}
      </div>
      <p className="visually-hidden" aria-live="polite">{announce}</p>
    </div>
  );
}
