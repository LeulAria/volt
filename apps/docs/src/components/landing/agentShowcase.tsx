import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minus,
  Plus,
  X,
} from "lucide-react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from "motion/react";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { cn } from "@/lib/cn";
import { COLUMN } from "./geometry";
import { EASE_OUT } from "./primitives";

type Shot = {
  src: string;
  alt: string;
  /** The file's pixel size: reserves the frame before the image loads. */
  width: number;
  height: number;
};

type Card = {
  title: string;
  /** What you would use it for, above the title. */
  use: string;
  badge?: string;
  body: string;
  /** The docs page that explains it. */
  docs: string;
  shot: Shot;
};

/** In the order they show: the two featured cards, the first screen of the grid, then the rest. */
const CARDS: Card[] = [
  {
    title: "Cloud machines",
    use: "Long runs, off your laptop",
    badge: "AWS",
    body: "Run a chat on another machine. Launch one in your AWS account, pick its size, region and lifetime, and steer the agent from your Mac, the web or your phone. It connects back over Volt Relay or Tailscale.",
    docs: "/docs/remote/cloud-machines",
    shot: {
      src: "/showcase/cloud-machines.png",
      alt: "Volt's Machines tab: running machines, spend and hours this month, and Add a Machine with New AWS Machine and Connect a Computer",
      width: 1600,
      height: 975,
    },
  },
  {
    title: "Artifacts",
    use: "Every file, every version",
    badge: "New",
    body: "Each document, deck, sheet or PDF an agent makes is kept with its versions, under the chat in the sidebar. Open one, compare two versions, or roll back.",
    docs: "/docs/workspace/artifacts",
    shot: {
      src: "/showcase/artifacts-sidebar.png",
      alt: "Volt's sidebar with a chat folded open: an Artifacts group listing a presentation, a proposal with versions 2 and 1, a spreadsheet and a PDF, above 4 files to review",
      width: 1254,
      height: 1034,
    },
  },
  {
    title: "Studio",
    use: "Cut a video with your agent",
    body: "A video and audio editor you share with your agents. They cut, trim and mix on the same timeline you edit, and you see every change.",
    docs: "/docs/tools/studio",
    shot: {
      src: "/showcase/studio.png",
      alt: "Volt Studio: a video timeline with clips and audio tracks, a preview and its inspector",
      width: 1250,
      height: 820,
    },
  },
  {
    title: "Volt Client",
    use: "Test an API where you write it",
    badge: "HTTP",
    body: "An API client in the editor. Collections, environments, tests and load runs, and an agent that writes the request from one sentence.",
    docs: "/docs/tools/volt-client",
    shot: {
      src: "/showcase/volt-client.png",
      alt: "Volt Client: a collection of requests, a request with its params, headers and body, and Edit with AI",
      width: 1640,
      height: 1110,
    },
  },
  {
    title: "Sandboxed",
    use: "Let it run without watching",
    body: "New chats run in an OS sandbox on macOS and Linux. Their terminals, checks and MCP servers stay inside the project, and a refused action shows up as a card.",
    docs: "/docs/security/sandbox",
    shot: {
      src: "/showcase/sandbox.png",
      alt: "Volt's sandbox: a chat's sandbox settings and what it may read, write and reach",
      width: 1240,
      height: 930,
    },
  },
  {
    title: "Scratch",
    use: "Sketch it before you ask",
    body: "A whiteboard before the chat. Sketch the idea and let the agent draw its diagrams on the same board.",
    docs: "/docs/workspace/scratch",
    shot: {
      src: "/showcase/scratch.png",
      alt: "A Volt Scratch board with a sketch and a diagram the agent drew",
      width: 2040,
      height: 1530,
    },
  },
  {
    title: "Workflows",
    use: "Chain agents into a pipeline",
    body: "Draw a workflow on a canvas: a trigger, agent steps, checks and notifications. Simulate it, run it, or edit it as YAML.",
    docs: "/docs/tools/workflows",
    shot: {
      src: "/showcase/workflow.png",
      alt: "Volt's workflow builder: a canvas of connected steps, with Simulate, Run and YAML in the toolbar and the inspector beside it",
      width: 1640,
      height: 1111,
    },
  },
  {
    title: "Skills",
    use: "Teach every agent a new trick",
    badge: "skills.sh",
    body: "Find any skill from skills.sh, plus plugins and MCP servers, in one search. Add one in a click and every agent can use it.",
    docs: "/docs/customize/skills-and-plugins",
    shot: {
      src: "/showcase/skills.png",
      alt: "Volt's skills browser: a search for plugins, skills and MCPs, a Discover row, and the popular skills on skills.sh with Add buttons",
      width: 804,
      height: 954,
    },
  },
  {
    title: "Automations",
    use: "Start an agent when a PR opens",
    body: "Start an agent on a schedule, a webhook, or an event from GitHub, GitLab, Slack, Linear, Jira, or Sentry.",
    docs: "/docs/tools/automations",
    shot: {
      src: "/showcase/automations.png",
      alt: "Volt's automation trigger menu: Scheduled, GitHub, GitLab, Slack, Microsoft Teams, Sentry, Linear, Jira and more, with GitHub's pull request events open",
      width: 970,
      height: 1148,
    },
  },
  {
    title: "Race models",
    use: "One prompt, several answers",
    body: "Send one prompt to two, three or four models at once. Each works in its own worktree; compare what they did side by side and keep the winner.",
    docs: "/docs/agents/worktrees-and-run-groups",
    shot: {
      src: "/showcase/run-group.png",
      alt: "A Volt run group: one prompt running on several models, each in its own worktree, with their results side by side",
      width: 1240,
      height: 769,
    },
  },
  {
    title: "Oversight",
    use: "Check that done means done",
    body: 'A turn audit checks an agent\'s "done" against what it really ran. Pin rules, give standing orders and a budget per chat, and answer every agent from one inbox.',
    docs: "/docs/tools/fleet",
    shot: {
      src: "/showcase/oversight.png",
      alt: "Volt's agent oversight: the Fleet inbox of agents that need you, with a turn audit",
      width: 1000,
      height: 1104,
    },
  },
  {
    title: "Voice",
    use: "Steer a run out loud",
    body: "Talk to your agents in a realtime call, with an API key or none at all. The voice hands work to the chat's agent, steers a running turn and tells you the result.",
    docs: "/docs/agents/voice",
    shot: {
      src: "/showcase/voice.png",
      alt: "Volt's voice chat with the chat's agent",
      width: 1112,
      height: 834,
    },
  },
  {
    title: "Anywhere",
    use: "Approve a command from your phone",
    body: "Pair your phone or any browser over your network or Tailscale. Follow every chat live, answer questions, approve commands and start new runs.",
    docs: "/docs/remote/web-and-phone",
    shot: {
      src: "/showcase/devices.png",
      alt: "Volt's Devices settings: pair a phone or a browser with this computer",
      width: 1100,
      height: 967,
    },
  },
  {
    title: "Orchestrator",
    use: "Split a big job into tasks",
    badge: "Subagents",
    body: "The agent that orchestrates. It splits the work into tasks, hands them to subagents, and checks each one off as it lands.",
    docs: "/docs/agents/side-chats-and-subagents",
    shot: {
      src: "/showcase/orchestrator.png",
      alt: "Volt's Tasks card above the composer, with five tasks done, one in progress, and six subagents running",
      width: 852,
      height: 738,
    },
  },
  {
    title: "Visible",
    use: "See what each turn changed",
    body: "Each change, each turn, each subagent. Every file sits under the turn that changed it, with the lines it added and removed.",
    docs: "/docs/workspace/changes-and-review",
    shot: {
      src: "/showcase/agent-turns.png",
      alt: "Volt's Agent turns tree: a turn that ran three subagents, each listing the files it changed with their line counts",
      width: 726,
      height: 794,
    },
  },
  {
    title: "In parallel",
    use: "Keep ten agents in view",
    body: "Agents run side by side. Each one keeps its model, status, and run time, and a click opens its chat beside yours.",
    docs: "/docs/agents/side-chats-and-subagents",
    shot: {
      src: "/showcase/previous-agents.png",
      alt: "Volt's Previous agents list with a subagent's hover card: its model, that it failed after 37 minutes, and a link to watch its chat",
      width: 1006,
      height: 986,
    },
  },
  {
    title: "Every model",
    use: "Switch model mid-conversation",
    body: "Claude, GPT, Gemini, Grok, or a local model in one picker. Tune context and effort per chat, and switch mid-conversation.",
    docs: "/docs/agents/models-and-providers",
    shot: {
      src: "/showcase/model-picker.png",
      alt: "Volt's model picker: provider tabs over a list of Claude models, with Sonnet 5.5 High checked, next to the context and effort menu",
      width: 946,
      height: 956,
    },
  },
  {
    title: "Accounts",
    use: "Never stop at a usage limit",
    badge: "Auto switch",
    body: "Sign in to several Claude accounts and see each one's session and weekly usage. Near a limit, Volt switches to the one with the most left.",
    docs: "/docs/agents/accounts",
    shot: {
      src: "/showcase/accounts.png",
      alt: "Volt's Claude accounts settings: two accounts with session and weekly usage bars, and Switch automatically turned on at 90% used",
      width: 970,
      height: 1148,
    },
  },
  {
    title: "Usage insights",
    use: "Know where the tokens went",
    body: "Track where your tokens and spend go. Tokens per day by kind, how much came from cache, and each model's share of the bill.",
    docs: "/docs/agents/usage",
    shot: {
      src: "/showcase/usage-insights.png",
      alt: "Volt's usage charts: tokens per day by kind with a tooltip for Oct 2, and each model's share of spend per day",
      width: 804,
      height: 954,
    },
  },
  {
    title: "Notes",
    use: "Hand a spec to a chat",
    body: "Notes with rich text, tables and drawings. Send a selection to a chat, and agents read and write notes too.",
    docs: "/docs/workspace/notes",
    shot: {
      src: "/showcase/notes.png",
      alt: "Volt Notes: a list of notes beside the editor, with a selection's Add to Chat bar",
      width: 1640,
      height: 1116,
    },
  },
];

/** The two cards in the wide row above the grid. */
const FEATURED = 2;
/** Grid cards on first view: with the featured row, nine in all. */
const INITIAL = 7;
/** Grid cards each "Load more" adds. */
const BATCH = 6;
const GRID_TOTAL = CARDS.length - FEATURED;

const CARD = "rounded-[30px] bg-[#161616] p-[5px]";
const PANEL = "rounded-[25px] bg-[#0c0e0d]";
const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-[#0099ff]/80";

const QUERIES = ["(min-width: 1280px)", "(min-width: 768px)"] as const;

function subscribeColumns(onChange: () => void) {
  const lists = QUERIES.map((query) => window.matchMedia(query));
  for (const list of lists) list.addEventListener("change", onChange);
  return () => {
    for (const list of lists) list.removeEventListener("change", onChange);
  };
}

function readColumns() {
  if (window.matchMedia(QUERIES[0]).matches) return 3;
  return window.matchMedia(QUERIES[1]).matches ? 2 : 1;
}

/** Three columns from xl, two from md, one below. The server renders three, which stack on a phone. */
function useColumns() {
  return useSyncExternalStore(subscribeColumns, readColumns, () => 3);
}

/**
 * Masonry without measuring: each card goes to the column that is shortest so far, by the height its
 * screenshot's shape gives it. Cards keep their column when more are added, so "Load more" only appends.
 */
function distribute(count: number, columns: number) {
  const heights = Array.from({ length: columns }, () => 0);
  const out = Array.from({ length: columns }, () => [] as number[]);
  for (let i = 0; i < count; i++) {
    const index = FEATURED + i;
    const { width, height } = CARDS[index].shot;
    let target = 0;
    for (let c = 1; c < columns; c++) {
      if (heights[c] < heights[target] - 0.01) target = c;
    }
    out[target].push(index);
    // the text panel is about six tenths of a column width
    heights[target] += height / width + 0.6;
  }
  return out;
}

/** What the agent window shows while agents work: two featured cards over a masonry grid that loads more. */
export function AgentShowcase() {
  const columns = useColumns();
  const [shown, setShown] = useState(INITIAL);
  const [open, setOpen] = useState<number | null>(null);
  const gridId = useId();
  const grid = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  /** The card to focus once the batch it came with has rendered. */
  const focusNext = useRef<number | null>(null);
  /** Cards before this index were there already, so only the new ones stagger in. */
  const batchStart = useRef(0);

  const layout = useMemo(() => distribute(shown, columns), [shown, columns]);
  const left = GRID_TOTAL - shown;
  const all = left <= 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each change of the shown count
  useEffect(() => {
    const index = focusNext.current;
    if (index === null) return;
    focusNext.current = null;
    grid.current
      ?.querySelector<HTMLButtonElement>(`[data-card="${index}"]`)
      ?.focus({ preventScroll: true });
  }, [shown]);

  const toggle = () => {
    if (all) {
      batchStart.current = 0;
      setShown(INITIAL);
      // the button rises with the grid: keep it on screen
      requestAnimationFrame(() =>
        more.current?.scrollIntoView({ block: "center" }),
      );
      return;
    }
    batchStart.current = FEATURED + shown;
    focusNext.current = FEATURED + shown;
    setShown(Math.min(GRID_TOTAL, shown + BATCH));
  };

  return (
    <section
      aria-label="Agents, in the open"
      // opaque so the column guides stop at this section; the cards draw their own edges
      className={cn(COLUMN, "relative bg-[#0a0d0c] py-24 md:py-32")}
    >
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4 px-2">
        <div>
          <p className="text-[15px] leading-[1.2] text-[#949695] md:text-[18px]">
            Agents, in the open
          </p>
          <h2 className="mt-2.5 text-balance text-[22px] font-medium leading-[1.2] tracking-[-0.01em] text-[#f7f9f8] md:mt-[14px] md:text-[26px]">
            Watch every agent work, start to finish
          </h2>
        </div>
        <p className="max-w-[400px] text-pretty text-[15px] leading-[1.6] text-[#8c8e8d] md:text-right">
          {CARDS.length} parts of Volt, each a real screenshot. Select a card to
          see it larger.
        </p>
      </div>

      <div className="mt-8 grid gap-[21px] md:mt-[43px] md:grid-cols-[1.35fr_1fr]">
        {CARDS.slice(0, FEATURED).map((card, index) => (
          <ShowcaseCard
            key={card.title}
            card={card}
            index={index}
            featured
            delay={index * 0.1}
            onOpen={setOpen}
          />
        ))}
      </div>

      <div
        id={gridId}
        ref={grid}
        className="mt-[21px] flex flex-col items-start gap-[21px] md:flex-row"
      >
        {layout.map((column, c) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: columns are positions, not items
            key={c}
            className="flex w-full min-w-0 flex-1 flex-col gap-[21px]"
          >
            {column.map((index) => (
              <ShowcaseCard
                key={CARDS[index].title}
                card={CARDS[index]}
                index={index}
                delay={
                  c * 0.07 +
                  Math.max(0, index - Math.max(batchStart.current, FEATURED)) *
                    0.04
                }
                onOpen={setOpen}
              />
            ))}
          </div>
        ))}
      </div>

      <div className="mt-10 flex flex-col items-center gap-3 md:mt-14">
        <button
          ref={more}
          type="button"
          aria-expanded={all}
          aria-controls={gridId}
          onClick={toggle}
          className={cn(
            FOCUS_RING,
            "group/more inline-flex h-11 items-center gap-2.5 rounded-full border border-white/15 bg-white/[0.03] pr-5 pl-4 text-[15px] font-medium text-[#f7f9f8] transition-[background-color,border-color,transform] duration-200 hover:border-white/30 hover:bg-white/[0.07] active:scale-[0.98] motion-reduce:transition-none",
          )}
        >
          <span className="grid size-5 place-items-center rounded-full bg-white/10 transition-transform duration-300 group-hover/more:rotate-90 motion-reduce:transition-none">
            {all ? (
              <Minus className="size-3.5" strokeWidth={2} />
            ) : (
              <Plus className="size-3.5" strokeWidth={2} />
            )}
          </span>
          {all ? "Show less" : "Load more"}
          {all ? null : (
            <span className="text-[#8c8e8d] tabular-nums">{left} left</span>
          )}
        </button>
        <p aria-live="polite" className="text-[13px] text-[#6f7170]">
          Showing {FEATURED + Math.min(shown, GRID_TOTAL)} of {CARDS.length}
        </p>
      </div>

      <Lightbox index={open} onChange={setOpen} />
    </section>
  );
}

/** How far a card leans toward the pointer, in degrees. */
const TILT = 2.4;
const SPRING = { stiffness: 220, damping: 22, mass: 0.6 };

function ShowcaseCard({
  card,
  index,
  featured,
  delay,
  onOpen,
}: {
  card: Card;
  index: number;
  featured?: boolean;
  delay: number;
  onOpen: (index: number) => void;
}) {
  const reduce = useReducedMotion();
  const surface = useRef<HTMLDivElement>(null);
  const rotateX = useSpring(useMotionValue(0), SPRING);
  const rotateY = useSpring(useMotionValue(0), SPRING);

  // mouse only: a finger has no hover, and a touch would leave the card leaning
  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const el = surface.current;
      if (!el || event.pointerType !== "mouse") return;
      const box = el.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width;
      const y = (event.clientY - box.top) / box.height;
      el.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
      el.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
      if (reduce) return;
      rotateX.set((0.5 - y) * 2 * TILT);
      rotateY.set((x - 0.5) * 2 * TILT);
    },
    [reduce, rotateX, rotateY],
  );

  const onPointerLeave = useCallback(() => {
    rotateX.set(0);
    rotateY.set(0);
  }, [rotateX, rotateY]);

  return (
    <motion.article
      initial={reduce ? false : { opacity: 0, y: 28 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -8% 0px" }}
      transition={{ duration: 0.7, ease: EASE_OUT, delay }}
      className="flex min-w-0 [perspective:1100px]"
    >
      <motion.div
        ref={surface}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        whileHover={reduce ? undefined : { y: -4 }}
        transition={{ duration: 0.35, ease: EASE_OUT }}
        style={{ rotateX, rotateY }}
        className={cn(
          CARD,
          "showcase-card group relative isolate flex w-full flex-col gap-[5px] will-change-transform",
        )}
      >
        {/* light that follows the pointer: seen in the card's rim, between and around the panels */}
        <span aria-hidden className="showcase-glow rounded-[30px]" />

        <div
          className={cn(
            PANEL,
            // not positioned: the title's button stretches to the card, not to this panel
            "px-6 pt-5 pb-6 md:px-7 md:pt-6 md:pb-7",
            featured && "md:px-8 md:pt-7",
          )}
        >
          <p className="font-mono text-[11.5px] uppercase leading-none tracking-[0.08em] text-[#6f7170] transition-colors duration-300 group-hover:text-[#0099ff]">
            {card.use}
          </p>
          <h3
            className={cn(
              "mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 font-medium leading-[1.2] tracking-[-0.01em] text-[#f9fbfa]",
              featured
                ? "text-[23px] md:text-[28px]"
                : "text-[20px] md:text-[22px]",
            )}
          >
            <button
              type="button"
              data-card={index}
              aria-haspopup="dialog"
              aria-label={`${card.title}: open the screenshot`}
              onClick={() => onOpen(index)}
              // stretched over the whole card, so the card is one target with one name
              className="text-left outline-none after:absolute after:inset-0 after:z-10 after:rounded-[30px] focus-visible:after:ring-2 focus-visible:after:ring-[#0099ff]/80"
            >
              {card.title}
            </button>
            {card.badge ? (
              <span className="inline-flex h-[22px] items-center rounded-full bg-[#0099ff] px-2.5 text-[12px] font-medium tracking-normal text-white">
                {card.badge}
              </span>
            ) : null}
          </h3>
          <p
            className={cn(
              "mt-2.5 text-pretty leading-[1.65] text-[#8c8e8d]",
              featured ? "text-[15px] md:text-[16px]" : "text-[14.5px]",
            )}
          >
            {card.body}
          </p>
        </div>

        <div
          className={cn(PANEL, "flex flex-1 p-3 md:p-4", featured && "md:p-5")}
        >
          <div className="relative w-full overflow-hidden rounded-[14px] ring-1 ring-white/[0.07]">
            <img
              src={card.shot.src}
              alt={card.shot.alt}
              width={card.shot.width}
              height={card.shot.height}
              loading="lazy"
              decoding="async"
              draggable={false}
              className={cn(
                "block h-auto w-full select-none transition-transform duration-[1400ms] ease-out group-hover:scale-[1.05] motion-reduce:transform-none motion-reduce:transition-none",
                // the featured pair share a row: fill the taller of the two frames
                featured && "md:h-full md:object-cover md:object-left-top",
              )}
            />
            <span
              aria-hidden
              className="absolute top-2.5 right-2.5 grid size-8 translate-y-1 place-items-center rounded-full bg-black/60 text-white/90 opacity-0 ring-1 ring-white/15 backdrop-blur-md transition-[opacity,transform] duration-300 group-hover:translate-y-0 group-hover:opacity-100 group-has-[:focus-visible]:translate-y-0 group-has-[:focus-visible]:opacity-100 motion-reduce:transition-none"
            >
              <Maximize2 className="size-3.5" strokeWidth={2} />
            </span>
          </div>
        </div>
      </motion.div>
    </motion.article>
  );
}

const ROUND_BUTTON =
  "grid size-9 place-items-center rounded-full bg-white/[0.08] text-white/85 transition-colors hover:bg-white/[0.16] hover:text-white";

/**
 * The opened card: its screenshot at full size with the copy and a link to its docs page. A native modal
 * dialog, so Esc closes it, focus stays inside and returns to the card on close.
 */
function Lightbox({
  index,
  onChange,
}: {
  index: number | null;
  onChange: (index: number | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const isOpen = index !== null;

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (isOpen && !el.open) el.showModal();
    if (!isOpen && el.open) el.close();
  }, [isOpen]);

  const card = index === null ? null : CARDS[index];
  const step = (by: 1 | -1) => {
    if (index === null) return;
    onChange((index + by + CARDS.length) % CARDS.length);
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onClose={() => onChange(null)}
      // a press on the backdrop lands on the dialog itself; Esc is the keyboard way out
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onChange(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") step(1);
        if (event.key === "ArrowLeft") step(-1);
      }}
      className="showcase-dialog m-auto w-[min(1120px,calc(100vw-24px))] max-w-none overflow-visible bg-transparent p-0 text-left backdrop:bg-black/75 backdrop:backdrop-blur-sm"
    >
      {card ? (
        <div
          className={cn(
            CARD,
            "flex max-h-[calc(100dvh-24px)] flex-col gap-[5px] overflow-y-auto overscroll-contain lg:flex-row",
          )}
        >
          <div
            className={cn(
              PANEL,
              "flex min-w-0 flex-1 items-center justify-center p-3 md:p-5",
            )}
          >
            <img
              // remounts per card, so the fade plays on each step
              key={card.shot.src}
              src={card.shot.src}
              alt={card.shot.alt}
              width={card.shot.width}
              height={card.shot.height}
              decoding="async"
              draggable={false}
              className="showcase-dialog-shot h-auto max-h-[52dvh] w-auto max-w-full rounded-[14px] object-contain ring-1 ring-white/[0.07] lg:max-h-[calc(100dvh-76px)]"
            />
          </div>

          <div
            className={cn(
              PANEL,
              "flex shrink-0 flex-col p-6 md:p-7 lg:w-[340px]",
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="font-mono text-[11.5px] uppercase leading-none tracking-[0.08em] text-[#0099ff]">
                {card.use}
              </p>
              <button
                type="button"
                aria-label="Close"
                onClick={() => onChange(null)}
                className={cn(ROUND_BUTTON, FOCUS_RING, "-mt-1 -mr-1")}
              >
                <X className="size-4" strokeWidth={2} />
              </button>
            </div>
            <h3
              id={titleId}
              className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[26px] font-medium leading-[1.2] tracking-[-0.01em] text-[#f9fbfa]"
            >
              {card.title}
              {card.badge ? (
                <span className="inline-flex h-[22px] items-center rounded-full bg-[#0099ff] px-2.5 text-[12px] font-medium tracking-normal text-white">
                  {card.badge}
                </span>
              ) : null}
            </h3>
            <p
              id={bodyId}
              className="mt-3 text-pretty text-[15.5px] leading-[1.7] text-[#a3a5a4]"
            >
              {card.body}
            </p>
            <a
              href={card.docs}
              className={cn(
                FOCUS_RING,
                "group/docs mt-6 inline-flex h-10 items-center gap-1.5 self-start rounded-full bg-[#f7f9f8] pr-3.5 pl-4 text-[14.5px] font-medium text-[#0a0d0c] transition-colors hover:bg-white",
              )}
            >
              Read the docs
              <ArrowUpRight
                className="size-4 transition-transform duration-200 group-hover/docs:translate-x-0.5 group-hover/docs:-translate-y-0.5 motion-reduce:transition-none"
                strokeWidth={2}
              />
            </a>

            <div className="mt-8 flex items-center justify-between gap-3 lg:mt-auto lg:pt-8">
              <p className="text-[13px] text-[#6f7170] tabular-nums">
                {(index ?? 0) + 1} / {CARDS.length}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  aria-label="Previous feature"
                  onClick={() => step(-1)}
                  className={cn(ROUND_BUTTON, FOCUS_RING)}
                >
                  <ChevronLeft className="size-[18px]" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  aria-label="Next feature"
                  onClick={() => step(1)}
                  className={cn(ROUND_BUTTON, FOCUS_RING)}
                >
                  <ChevronRight className="size-[18px]" strokeWidth={1.75} />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
