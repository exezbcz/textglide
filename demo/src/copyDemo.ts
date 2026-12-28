/**
 * Plays recorded drags (scripts/record-demo.mjs) on a page, then shows what PDF.js and textglide each put on the clipboard.
 * The page holds the finished comparison from the start, so without this script, or with reduced motion, nothing is missing but the movement.
 */
type Recording = { view: number[]; steps: [x: number, y: number, outline: number][]; outlines: string[] };

const load: Record<string, () => Promise<{ default: unknown }>> = {
  paragraph: () => import("./recordings/paragraph.json"),
  formula: () => import("./recordings/formula.json"),
};
const examples = Object.keys(load);
const CARET = "M-5.5-15.5C-2.5-15.5-.8-14.4 0-12.8C.8-14.4 2.5-15.5 5.5-15.5M-5.5 15.5C-2.5 15.5-.8 14.4 0 12.8C.8 14.4 2.5 15.5 5.5 15.5M0-12.8V12.8";

/** Seconds. The clock of an example starts with the pastes leaving, and ends after they have been on screen for a while. */
const START = 0.6;
const PRESS = 0.3;
const PASTE = 0.75;
const HOLD = 5;
/** As long as the pages take to fade into each other in site.css. */
const FADE = 0.25;
/** How long the pointer takes to the end of an example that someone has chosen. */
const ARRIVE = 0.45;
/** How much of the finished comparison is left when the demo first comes on screen. */
const FIRST_HOLD = 1.4;

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (t: number) => Math.min(1, Math.max(0, t));

export function copyDemo(root: HTMLElement, buttons: HTMLButtonElement[]) {
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const recordings = new Map<string, Recording>();
  const svg = root.querySelector("svg")!;
  const sides = [...root.querySelectorAll<HTMLElement>("[data-side]")];
  let example = examples[0];
  let wanted = example;
  /** Once someone has chosen an example, it stays. Until then they take turns. */
  let chosen = false;
  let time = Infinity;
  /** What was drawn last, and what was drawn before a switch: the pointer goes on from there, and the selection fades with its page. */
  type Drawn = { x: number; y: number; selection: string };
  let drawn: Drawn | null = null;
  let before: Drawn | null = null;
  /** Since someone chose an example. */
  let arrived = Infinity;
  let last = 0;
  let frame = 0;
  let visible = false;
  let started = false;
  let held = false;

  const drag = (recording: Recording) => (recording.steps.length - 1) / 60;
  const length = (recording: Recording) => START + drag(recording) + PASTE + HOLD;

  function draw() {
    const recording = recordings.get(example);
    if (!recording) return;
    const { steps, view, outlines } = recording;
    const step = steps[Math.round(clamp((time - START) / drag(recording)) * (steps.length - 1))];
    /** From what was there before a switch to what is there now. */
    const since = time < START ? time : arrived;
    const way = before ? smooth(clamp(since / (time < START ? START : ARRIVE))) : 1;
    const left = clamp(1 - since / FADE);
    const x = way < 1 ? before!.x + (step[0] - before!.x) * way : step[0];
    const y = way < 1 ? before!.y + (step[1] - before!.y) * way : step[1];
    const selection = `transform="translate(${-view[0]} ${-view[1]})" d="${outlines[step[2]]}"`;
    drawn = { x, y, selection };
    svg.innerHTML = `${way < 1 ? `<path fill-opacity="${0.25 * left}" ${before!.selection}/>` : ""}<path fill-opacity="${0.25 * way}" ${selection}/><g transform="translate(${x} ${y})"><path class="halo" d="${CARET}"/><path class="caret" d="${CARET}"/></g>`;
    const released = time - START - drag(recording);
    root.toggleAttribute("data-keys", released > PRESS - 0.25 && released < PASTE + 0.5);
    root.toggleAttribute("data-pressed", released > PRESS && released < PRESS + 0.16);
    for (const side of sides) side.toggleAttribute("data-empty", released < PASTE + (side.dataset.side === "textglide" ? 0.3 : 0));
  }

  function show(name: string) {
    example = name;
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.show === name));
    for (const part of root.querySelectorAll<HTMLElement>("[data-example]")) part.toggleAttribute("data-off", part.dataset.example !== name);
  }

  async function fetched(name: string) {
    try {
      if (!recordings.has(name)) recordings.set(name, (await load[name]()).default as Recording);
      return true;
    } catch {
      return false;
    }
  }

  /** The finished comparison of an example, without playing how it came about. */
  async function open(name: string) {
    wanted = name;
    if (!recordings.has(name)) {
      // The comparison is in the page already. Only the highlight waits, and stays away if the recording never comes
      show(name);
      drawn = null;
      svg.replaceChildren();
      for (const part of [root, ...sides]) for (const state of ["data-keys", "data-pressed", "data-empty"]) part.removeAttribute(state);
      // Another one may be chosen while this is loading
      if (!(await fetched(name)) || wanted !== name) return;
    }
    show(name);
    before = calm.matches ? null : drawn;
    arrived = 0;
    time = calm.matches ? Infinity : length(recordings.get(name)!) - HOLD + 0.6;
    draw();
  }

  function tick(now: number) {
    frame = 0;
    const recording = recordings.get(example);
    if (!visible || !recording || calm.matches) return;
    const step = Math.min(0.1, (now - last) / 1000);
    last = now;
    const finished = time > START + drag(recording) + PASTE + 0.6;
    // Reading or selecting what was pasted holds it on screen
    if (!finished || !held) time += step;
    arrived += step;
    if (time >= length(recording)) {
      const turn = examples[(examples.indexOf(example) + 1) % examples.length];
      // One that is not loaded yet, or never comes, misses its turn
      const next = chosen || !recordings.has(turn) ? example : turn;
      before = drawn;
      show(next);
      time = 0;
    }
    draw();
    frame = requestAnimationFrame(tick);
  }
  const run = () => {
    if (frame || !visible || calm.matches) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  };

  for (const button of buttons)
    button.addEventListener("click", () => {
      chosen = started = true;
      void open(button.dataset.show!).then(run);
    });
  for (const paste of root.querySelectorAll(".paste")) {
    paste.addEventListener("pointerenter", () => (held = true));
    paste.addEventListener("pointerleave", () => (held = false));
  }
  calm.addEventListener("change", () => {
    time = calm.matches ? Infinity : 0;
    before = null;
    draw();
    run();
  });

  new IntersectionObserver(
    async ([entry]) => {
      visible = entry.isIntersecting;
      // It starts once a good part of it can be seen, and then goes on for as long as any of it can
      if (!started && entry.intersectionRatio >= 0.3) {
        started = true;
        await open(example);
        // A choice made while this was loading has set the clock already
        const recording = recordings.get(example);
        if (recording && !calm.matches && !chosen) time = length(recording) - FIRST_HOLD;
        run();
        for (const name of examples) await fetched(name);
      }
      if (started) run();
    },
    { threshold: [0, 0.3] },
  ).observe(root);
}
