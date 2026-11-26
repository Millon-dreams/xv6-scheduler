// Build the final report (report/Final_Report_xv6_Scheduling.docx).
//
//   NODE_PATH=~/docxgen/node_modules node report/build_report.js
//
// Every measured number in the text is read from report/figures/numbers.json,
// which tools/analyze.py writes from results/*.csv, so the prose cannot drift
// away from the data.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const {
  Document, Packer, Paragraph, TextRun, AlignmentType, LevelFormat,
  Footer, PageNumber, BorderStyle,
} = require("docx");
const H = require("./docx_helpers");
const { P, H1, H2, bullets, code, table, figure, figurePair, BODY_FONT, HEAD_FONT, BODY_SIZE } = H;

const HERE = __dirname;
const ROOT = path.join(HERE, "..");
const FIG = (f) => path.join(HERE, "figures", f);
const N = JSON.parse(fs.readFileSync(FIG("numbers.json"), "utf8"));
// The last commit that changed what runs inside xv6 (not the tools or report).
const COMMIT = execSync("git log -1 --format=%h -- kernel user Makefile", { cwd: ROOT }).toString().trim();
const UPSTREAM = execSync("git rev-parse --short xv6-riscv-rev5^{commit}", { cwd: ROOT }).toString().trim();
// Lines added since the upstream tag, for Section 3.
const added = (paths) => execSync(`git diff --numstat xv6-riscv-rev5 ${COMMIT} -- ${paths}`, { cwd: ROOT })
  .toString().trim().split("\n").filter(Boolean)
  .reduce((s, l) => s + (parseInt(l.split("\t")[0], 10) || 0), 0);
const KLINES = added("kernel");
const ULINES = added("user");
const REPO = "https://github.com/Millon-dreams/xv6-scheduler";
// Names and student IDs are kept out of the public repository. The copy handed
// in is built with report/team.local.json (git-ignored), which holds
// { "members": ["<ID> <name>", "<ID> <name>"] } in the order of Team Roles.
const TEAM_FILE = path.join(HERE, "team.local.json");
const MEMBERS = fs.existsSync(TEAM_FILE)
  ? JSON.parse(fs.readFileSync(TEAM_FILE, "utf8")).members
  : ["Member 1", "Member 2"];
const TEAM_LINE = fs.existsSync(TEAM_FILE) ? `Team: ${MEMBERS.join("  ·  ")}  ·  ` : "";

// Round halves up on the decimal value, as tools/analyze.py labels the
// figures (toFixed() works on the binary value, so 30.95 would become 30.9 in
// the text and 31.0 in a figure).
const rnd = (x, d) => Number(Math.round(Number(`${Number(x)}e${d}`)) + `e-${d}`);
const f0 = (x) => rnd(x, 0).toLocaleString("en-US");
const f1 = (x) => rnd(x, 1).toFixed(1);
const f2 = (x) => rnd(x, 2).toFixed(2);
const f3 = (x) => rnd(x, 3).toFixed(3);
const pm = (s, f = f0) => `${f(s.mean)} ± ${f(s.sd)}`;
const POL = ["RR", "PRIORITY", "LOTTERY", "MLFQ"];
const B = N.baseline, W = N.wake, S = N.share, Q = N.quanta, BO = N.boost, G = N.game, A = N.aging;
const T1 = "0.1 s", T10 = "10 ms";
const minOf = (xs) => Math.min(...xs), maxOf = (xs) => Math.max(...xs);
const andList = (xs) => (xs.length < 2 ? String(xs[0]) : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);
// Share of the gamers' CPU time that tick sampling saw, under the original rule.
const gamerSeen = 100 * G.original.gamer_tick_run_ms / G.original.gamer_counter_run_ms;

const boosts = Object.keys(BO).map(Number).sort((a, b) => a - b);
const bestBoost = boosts.filter((b) => b > 0).reduce((a, b) => (BO[b].wake.mean < BO[a].wake.mean ? b : a));
const turnGain = (1 - B.MLFQ.mix.turnaround.mean / B.RR.mix.turnaround.mean) * 100;
const conv = N.converge;
const convKeys = Object.keys(conv).map(Number).sort((a, b) => a - b);
const ov = N.overhead;
const ovN = Object.keys(ov.RR).map(Number).sort((a, b) => a - b);
const nmax = ovN[ovN.length - 1];
const idleAll = POL.flatMap((p) => ovN.map((n) => ov[p][n].idle_pct));
const smpUs = POL.map((p) => N.overhead_smp3[p].mean);
const minRuns = (xs) => Math.min(...xs);

// ------------------------------------------------------------------ content
const body = [];
const add = (...xs) => xs.forEach((x) => (Array.isArray(x) ? body.push(...x) : body.push(x)));
const nextT = () => H.nextTable();
const nextF = () => H.nextFigure();
const lastF = () => H.nextFigure() - 1;   // the figure just added

// Title block.
add(new Paragraph({
  children: [new TextRun({ text: "Beyond Round-Robin: Implementing and Evaluating Priority, Lottery, and MLFQ Schedulers in xv6", bold: true, size: 32, font: HEAD_FONT })],
  alignment: AlignmentType.CENTER, spacing: { after: 120 },
}));
add(new Paragraph({
  children: [new TextRun({ text: "Operating System Term Project — Final Report, Fall 2026", size: 22, font: HEAD_FONT })],
  alignment: AlignmentType.CENTER, spacing: { after: 60 },
}));
add(new Paragraph({
  children: [new TextRun({ text: `${TEAM_LINE}Submitted: December 29, 2026`, size: 20 })],
  alignment: AlignmentType.CENTER, spacing: { after: 40 },
}));
add(new Paragraph({
  children: [new TextRun({ text: `Code and data: ${REPO}`, size: 20 })],
  alignment: AlignmentType.CENTER, spacing: { after: 200 },
  border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 8 } },
}));

// Abstract.
add(new Paragraph({ children: [new TextRun({ text: "Abstract", bold: true, font: HEAD_FONT, size: 22 })], spacing: { after: 60 } }));
add(P(`xv6, MIT's teaching operating system, schedules processes round-robin with a one-tick quantum and keeps no record of how processes use the CPU. We added three policies to the RISC-V version of xv6 — priority scheduling with aging, lottery scheduling, and a three-level feedback queue (MLFQ) with a periodic boost — selectable at build time next to the original round-robin (RR), together with per-process accounting at tick and at 0.1 µs resolution, four system calls, a \`ps\` command, a workload generator, and a harness that runs the whole evaluation under QEMU. Over ${f0(N.total.runs)} runs (${f0(N.total.procs)} process records, ${N.total.configs} boots of QEMU) we find that lottery scheduling gives CPU shares of ${S.LOTTERY.shares.map(f1).join(" / ")}% for tickets in the ratio 1:2:3:4; that priority scheduling without aging starves every lower-priority process; and that MLFQ cuts the wakeup latency of interactive processes from ${f1(W.RR[T1].mean)} ms under RR to ${f1(W.MLFQ[T1].mean)} ms, with the best boost period near ${bestBoost} ticks. We also show that the textbook MLFQ demotion rule can be gamed — a process that sleeps before each timer tick keeps the top queue, and tick sampling charges it with ${gamerSeen < 0.5 ? "none" : f0(gamerSeen) + "%"} of the CPU time it uses — and fix it by charging CPU time per level with the time counter. All four kernels pass xv6's \`usertests\` on three CPUs.`));

// 1. Introduction
add(H1("1. Introduction"));
add(P(`Every CPU in xv6 runs \`scheduler()\` in \`kernel/proc.c\`, which walks the 64-entry process table and runs each RUNNABLE process in turn. A timer interrupt about every 0.1 s (1,000,000 cycles of the time counter) makes the trap handlers call \`yield()\`. The result is round-robin with a one-tick quantum: every process is treated the same, there is no way to express importance or CPU share, interactive and CPU-bound processes are not told apart, and the kernel does not record how much CPU time a process has used.`));
add(P(`In class we studied priority, proportional-share and multi-level feedback queue scheduling on paper. This project builds them inside a real kernel, where timer interrupts, per-process locks and several CPUs have to be handled correctly, and then measures how each policy behaves. It goes beyond the course material in three ways: the policies run in a multiprocessor kernel rather than a simulator; we had to build the measurement infrastructure the kernel lacked; and the evaluation answers questions a textbook treatment leaves open — how quickly lottery scheduling converges, what the MLFQ boost period should be, whether MLFQ can be cheated, and what the scheduler itself costs.`));
add(P("**Contributions.**", { after: 40 }));
add(bullets([
  "Three new policies — priority with aging, lottery, and MLFQ with boost — sharing one dispatch path that is safe on several CPUs, selected with `make qemu SCHEDULER=...` (Section 3).",
  "Per-process accounting at tick and at time-counter resolution, including each process's wakeup latency, and four system calls (`setpriority`, `settickets`, `getprocinfo`, `getschedstat`) with a `ps` command.",
  "A demonstration that tick-sampled MLFQ can be gamed, and a fix that charges CPU time per level with the time counter (Sections 3.3 and 5.6).",
  `\`schedtest\` (nine workloads) and a harness (\`tools/runexp.py\`, \`tools/analyze.py\`) that runs the whole evaluation unattended and draws every figure in this report; an evaluation over ${f0(N.total.runs)} runs (Sections 4–5).`,
]));

// 2. Background and related work
add(H1("2. Background and Related Work"));
add(H2("2.1 Scheduling in xv6"));
add(P(`We work on the official \`mit-pdos/xv6-riscv\` repository at tag \`xv6-riscv-rev5\` (commit \`${UPSTREAM}\`) [2], which matches revision 5 of the xv6 book [1]; later commits changed internal kernel interfaces, and fixing the version keeps our code consistent with the book. Each process has a \`struct proc\` protected by its own spin lock \`p->lock\`. The scheduler takes \`p->lock\`, marks the process RUNNING and calls \`swtch()\`; the process gives the CPU back through \`sched()\` from \`yield()\`, \`sleep()\` or \`exit()\`, still holding its lock, which the scheduler then releases. Only CPU 0 advances the global \`ticks\` counter in \`clockintr()\`, but every CPU receives its own timer interrupt, and \`usertrap()\` and \`kerneltrap()\` call \`yield()\` on each one. Acquiring a spin lock disables interrupts on that CPU, so a timer interrupt never arrives while the CPU holds a lock — a property our tick handling relies on.`));
add(H2("2.2 The three policies"));
add(P(`**Priority scheduling** always runs the most important RUNNABLE process; it is simple and predictable but starves low-priority work unless waiting processes are gradually promoted (*aging*). **Lottery scheduling** [3] gives each process tickets and draws a winning ticket at every decision, so each process receives CPU time in proportion to its tickets on average — fair only over many draws. **MLFQ** [4] infers what a process is from how it behaves: a process that uses its whole time slice is treated as CPU-bound and moves down to a lower-priority queue with a longer slice, one that blocks early stays up, and a periodic *boost* returns every process to the top so that nothing starves and processes whose behaviour changes are re-classified.`));
add(H2("2.3 Related work"));
add(P(`Production kernels have moved from these textbook policies to deterministic proportional share. Linux's Completely Fair Scheduler (CFS), introduced in 2.6.23 in 2007 [9], charges each task *virtual runtime* — CPU time scaled by its weight — and always runs the task with the least, kept in a red-black tree; this is proportional share without lottery's randomness, close in spirit to stride scheduling [6]. Since Linux 6.6, released in October 2023 [11], the policy is EEVDF [10], based on the algorithm of Stoica and Abdel-Wahab [7], which adds a virtual deadline to each task so that latency-sensitive tasks with short slices are served sooner without being given more CPU — the same latency problem MLFQ attacks with queues and boosts. The BSD and Solaris schedulers discussed in [4] derive priority from recent CPU usage, as MLFQ does, and OSTEP [4] describes both the gaming attack on MLFQ that we reproduce and the accounting rule that prevents it. On multicore machines, Lozi et al. [8] found that Linux's per-core run queues and load balancing left cores idle while threads waited ("a decade of wasted cores"); xv6's single shared process table cannot have that problem, but pays for it in lock contention (Section 5.8). We do not propose a new policy; our contribution is to implement the classic ones side by side in one small kernel, measure them with the same instruments, and fix one weakness along the way.`));

// 3. Design and implementation
add(H1("3. Design and Implementation"));
add(P(`Figure 1 shows the path from a timer interrupt through the scheduler, and Table 1 lists the files we changed. In all, ${f0(KLINES)} lines were added to the kernel and ${f0(ULINES)} to user space; the policy is fixed at build time by a \`-DSCHEDULER\` flag, so each kernel contains exactly one policy and no run-time dispatch.`));
add(figure(FIG("fig_design.png"), 6.3, "How a timer tick reaches the scheduler. Every policy shares this path; only `pickproc()` and the quantum differ."));
add(table(["File", "Change"], [
  ["`kernel/sched.h` (new)", "Policy ids, tunable parameters, and `struct procinfo` / `struct schedstat`, shared with user space."],
  ["`kernel/proc.h`, `proc.c`", "Scheduling and accounting fields; `pickproc()` / `runproc()` and the new `scheduler()`; tick handling; the new system calls' kernel side; extra columns in the Ctrl-P listing."],
  ["`kernel/trap.c`", "`clockintr()` calls `sched_tick_all()`; the trap handlers yield only when `sched_tick_proc()` says so; tick length from `TICK_CYCLES`."],
  ["`kernel/rand.c` (new)", "xorshift64* pseudo-random generator seeded from the time counter; the kernel had none."],
  ["`kernel/syscall.[ch]`, `sysproc.c`, `user/usys.pl`, `user/user.h`", "System calls `setpriority`, `settickets`, `getprocinfo`, `getschedstat`."],
  ["`user/ps.c`, `user/schedtest.c` (new)", "Process listing; workload generator and per-run report."],
  ["`Makefile`", "`SCHEDULER`, `TICKCYCLES`, `BOOSTTICKS`, `AGINGTICKS`, `MLFQQUANTA`, `MLFQSTRICT`; the kernel rebuilds when any of them changes."],
  ["`tools/` (new)", "`runexp.py` runs the evaluation under QEMU; `analyze.py` and `design_figure.py` draw the figures; `demo.sh` prepares and runs the demonstration."],
], [0.3, 0.7], "Files changed, relative to xv6-riscv-rev5."));

add(H2("3.1 One dispatch path, safe on several CPUs"));
add(P(`All four policies run the same loop: \`pickproc()\` chooses a process and returns it with its lock held, and \`runproc()\` stamps it and switches to it. The loop is timed with the RISC-V time counter so that the cost of every decision is recorded. Round-robin was rewritten in this form too — a cyclic scan that resumes after the last process this CPU ran, which is what xv6's nested loop does — so that all four policies are measured in the same way.`));
add(P(`The main correctness problem is that choosing a process means comparing processes whose locks cannot all be held at once: taking a second \`p->lock\` while holding one can deadlock against another CPU taking the same two in the opposite order. \`pickproc()\` therefore takes one lock at a time while it scans, remembers the best candidate, and then takes that candidate's lock again and **re-checks that it is still RUNNABLE**. If another CPU has taken it in the meantime, the scan starts over (the end of \`pickproc()\`, slightly simplified):`, { keepNext: true }));
add(code([
  "for(;;){",
  "  best = <policy-specific scan, one p->lock at a time>;",
  "  if(best == 0)",
  "    return 0;                 // nothing to run",
  "  acquire(&best->lock);",
  "  if(best->state == RUNNABLE)",
  "    return best;              // committed; the caller releases the lock",
  "  release(&best->lock);       // the winner changed state: scan again",
  "}",
]));
add(P(`The comparison may read a stale field of the previous best candidate, which can cost one sub-optimal choice but can never run a process twice. The same rule shaped the rest of the design: \`clockintr()\` calls \`sched_tick_all()\` only after releasing \`tickslock\`, because \`wakeup()\` already takes \`tickslock\` before \`p->lock\`; the MLFQ check for waiting higher-priority work releases the running process's lock before scanning; and \`getprocinfo()\` takes \`wait_lock\` before any \`p->lock\`, as \`wait()\` does. Ties between equally ranked processes are broken by a dispatch stamp incremented with an atomic instruction, so that equals are served round-robin rather than in table order.`));

add(H2("3.2 Ticks and quanta"));
add(P(`xv6 yields on every timer interrupt. We split that into two functions. \`sched_tick_proc()\` runs on the CPU that took the interrupt, charges the tick to the running process, and returns whether the process should give up the CPU; the trap handler yields only then. \`sched_tick_all()\` runs once per tick on CPU 0 and charges waiting and sleeping time to every other process, ages priorities, and performs the MLFQ boost. RR, priority and lottery yield at every tick, as xv6 does; MLFQ yields when its quantum is used up or a higher queue has work.`));

add(H2("3.3 The policies"));
add(P(`**Priority with aging.** Priorities run from 0 (highest) to 20, default 10, inherited on \`fork()\` and set with \`setpriority()\`. The scheduler runs the RUNNABLE process with the smallest *effective* priority. A process that has been RUNNABLE for \`AGINGTICKS\` ticks without running moves up one level; its effective priority drops back to its base as soon as it is dispatched, so aging is a way out of starvation, not a permanent promotion. \`AGINGTICKS=0\` disables aging.`));
add(P(`**Lottery.** Tickets default to 10, are inherited on \`fork()\`, and are set with \`settickets()\`. One pass over the table adds up the tickets of RUNNABLE processes; \`randn()\` draws a number below that total; a second pass walks the running sum to the winner. The generator is xorshift64* with a single state for all CPUs, protected by its own spin lock, so drawing needs no process lock and cannot race. It is seeded once per boot from the time counter (mixed with splitmix64), which depends on how long that boot took; every run records the seed, and the ${N.seeds.boots} boots of lottery kernels in our evaluation used ${N.seeds.distinct} distinct seeds, so runs from different boots are independent samples. Processes can change state between the two passes, so the last RUNNABLE process seen is the fallback, and the winner is re-checked under its lock as usual.`));
add(P(`**MLFQ.** Three queues with quanta of 1, 2 and 4 ticks by default. New processes start in the top queue, and every \`BOOSTTICKS\` ticks (20 by default, the best value in Section 5.5) every process returns to the top. Two refinements go beyond the design in our proposal. First, when the running process is below the top queue and some process is waiting in a higher queue, \`sched_tick_proc()\` makes it yield at the next tick instead of finishing a quantum of up to four ticks; without this an interactive process that wakes up could wait longer than under plain RR. Second, the demotion rule. The textbook rule we first implemented — a process that uses its whole quantum drops a level, one that blocks first keeps its level — can be gamed: a process that always sleeps just before the quantum runs out stays at the top forever. In a tick-driven kernel it is even easier, because a process is only charged when a timer interrupt catches it running, so one that always sleeps just before the tick is almost never charged. Following OSTEP's improved rule [4], we now add up the CPU time a process uses at a level across sleeps, measured with the time counter in \`runproc()\`, and demote it once that reaches the level's allotment (its quantum), however the time was spent. A running process can only be stopped at a tick, so at every tick \`sched_tick_proc()\` checks whether running on to the next tick would exceed the allotment; if so, the process is stopped **and demoted** at this tick. It therefore never uses more than its allotment at a level while running through ticks — a process dispatched 70 ms before a tick at the top level (100 ms allotment) is demoted at that tick, having used 70 ms — and at most one slice more when it accumulates the time in short bursts between ticks. Our first version instead waited until the allotment was actually exceeded, which let a process dispatched part-way through a tick overshoot by almost a whole tick and kept CPU-bound processes in the upper queues about twice as long. The old rule remains available as \`MLFQSTRICT=0\`; Section 5.6 compares the two. One process is exempt from demotion under either rule: \`init\`, which reaps every orphan and must not be starved (Section 3.5).`));

add(H2("3.4 Accounting and system calls"));
add(P(`Each process records its creation, first-dispatch and exit ticks and the ticks it spent running, waiting and sleeping, as planned. A 0.1 s tick is far too coarse for interactive processes, whose CPU bursts last a few milliseconds (Section 5.4), so we also account in cycles of the RISC-V time counter (10 MHz under QEMU, 0.1 µs per count). Every place that makes a process RUNNABLE goes through \`make_runnable()\`, which stamps the time and notes whether the process is coming out of \`sleep()\`; \`runproc()\` adds the time since that stamp to the process's waiting time and, after a wakeup, to its *wakeup latency*, and adds the time until the process gives the CPU back to its running time. Table 2 lists the system calls.`));
add(table(["System call", "Purpose"], [
  ["`int setpriority(int pid, int prio)`", "Set the base priority (0–20) of a process, `pid` 0 meaning the caller; returns the old value."],
  ["`int settickets(int pid, int n)`", "Set the lottery tickets of a process; returns the old value."],
  ["`int getprocinfo(struct procinfo *buf, int nmax)`", "Copy scheduling state and accounting of every live process; returns the count. Used by `ps` and `schedtest`."],
  ["`int getschedstat(struct schedstat *st)`", "Policy, parameters, random seed, the number of scheduling decisions, the time they took, and context switches."],
], [0.42, 0.58], "System calls added."));

add(H2("3.5 Workloads, harness and testing"));
add(P(`\`schedtest\` forks children of four kinds: *CPU-bound* ones spin in a tight loop; *I/O-bound* ones compute for about 4 ms and then \`pause(1)\`, imitating an interactive program waiting for input; *phased* ones are CPU-bound for a while and then turn I/O-bound; *gamers* compute for 0.3 units of work (about a quarter of a tick) and sleep until the next tick; three of them fit well inside one tick. Fixed-work workloads (\`cpu\`, \`io\`, \`mix\`) measure turnaround, response and waiting time. Fixed-duration workloads (\`fair\`, \`lottery\`, \`prio\`, \`game\`, \`phase\`) run every child until the same deadline, so the CPU each child gets is decided by the policy rather than by how much work it was given. Each child reads its own accounting with \`getprocinfo()\` just before exiting and leaves it in a file for the parent. \`tools/runexp.py\` builds each kernel configuration, boots it under QEMU, types the commands at the shell, waits for the prompt, and collects the machine-readable lines \`schedtest -c\` prints; \`tools/analyze.py\` turns them into the figures below.`));
add(P(`**Testing.** Each of the four kernels passes xv6's full \`usertests\` suite on three CPUs, and none of the ${f0(N.total.runs)} runs of the evaluation hit a kernel panic or an unexpected trap. The harness also caught a bug in our own tool: the first version sent the children's reports through one pipe, and because xv6's \`pipewrite()\` is not atomic once the 512-byte buffer is full, reports from 16 children finishing together interleaved and crashed the parent. We moved to one file per child and re-ran every experiment. A second flaw was in the experiment design: each child of the \`prio\` workload used to set its own priority, which it could only do once it had been scheduled — so a low-priority child that never ran kept the inherited priority 10. The parent now sets every child's priority (and, for \`lottery\`, its tickets) right after \`fork()\`. The third was an accounting bug found by checking the data for consistency: the same six units of work showed about half the CPU time under MLFQ as under RR. A process's running time was only brought up to date when it gave up the CPU, so a child reading its own accounting missed the slice it was in — up to four ticks under MLFQ. \`getprocinfo()\` now adds the current slice of a running process; afterwards the CPU time per unit of work no longer depends on the policy — what remains is the host's speed, which varies from boot to boot (Section 4). The fourth problem was in MLFQ itself, and \`usertests\` found it. Its \`reparent\` test forks 200 children that each fork a grandchild and exit; on three CPUs it failed in about half of the runs under MLFQ, with either demotion rule, and never under RR. Debugging output at the failure showed 58 of the 64 process slots held by zombie grandchildren waiting for \`init\`, which had been demoted to the second queue: every new process enters the top queue, so the stream of forks kept the top queue busy and starved \`init\` until the next boost, and \`fork()\` ran out of slots first. This is MLFQ's starvation problem in miniature: the boost bounds the wait, but 2 s is enough to fill the process table. \`init\` is now never demoted, and the test passed 20 of 20 runs under both rules. All results in this report were measured with this fix.`));

// 4. Methodology
add(H1("4. Evaluation Methodology"));
add(P(`**Platform and code.** All measurements were taken on our own machine: an AMD Ryzen 9 9900X running Windows 11 with WSL 2 (Ubuntu 24.04), QEMU 8.2.2 (TCG) emulating the \`virt\` machine with 128 MB, and \`riscv64-linux-gnu-gcc\` 13.3. The code and all raw results are in our repository (${REPO}), branch \`sched-project\`; the kernel measured is commit \`${COMMIT}\` of that repository, which is upstream \`xv6-riscv-rev5\` (\`${UPSTREAM}\`) plus our changes; later commits change only this report and the analysis scripts, not \`kernel/\`, \`user/\` or the \`Makefile\`. Unless stated otherwise xv6 runs on **one CPU** with the default 0.1 s tick, MLFQ quanta 1/2/4 ticks, a boost every 20 ticks and the new demotion rule, and aging after 5 ticks.`));
add(P(`**Host speed.** Under QEMU the guest's time follows the host's clock, so any time we measure also depends on how fast the host happens to run QEMU. We therefore start every boot with a calibration run — one CPU-bound process doing 10 units of work alone — and take its CPU time per unit as that boot's speed. Across the ${N.calib.boots} boots of the evaluation one unit cost ${f1(N.calib.min)}–${f1(N.calib.max)} ms (median ${f1(N.calib.median)}, standard deviation ${f1(N.calib.sd)} ms), and ${N.calib.within10} of them lay within 10% of the median. ${N.calib.slow.length ? `${N.calib.slow.length === 1 ? "The one exception" : `The ${N.calib.slow.length} exceptions`} ran ${andList(N.calib.slow.map((v) => f0((v / N.calib.median - 1) * 100)))}% slow, presumably while other work ran on the host. ` : ""}Because every setting runs in three interleaved boots (below), such a boot is diluted and shows in the error bars — unless it strikes all three boots of one setting. That happened once: in our first pass all three boots of MLFQ with quanta 1/1/1 ran 9–29% slow, whereas a check on an idle host found that setting only about 5% slower than 1/2/4. We therefore repeated the quanta experiment (E5) as a whole, and report the repeat.`));
add(P(`**Metrics.** *Turnaround* is exit minus creation; *response* is first dispatch minus creation; *waiting* is time RUNNABLE but not running; *wakeup latency* is the delay between a sleeping process being woken and running, averaged over all wakeups of the interactive processes of a run; *CPU share* is a process's running time over the total. All come from the time counter. For fairness among processes with equal entitlements we use Jain's index J = (Σx)² / (n·Σx²) [5] over the CPU time of each process; for proportional share the *share error* of a run is the mean over its children of |share − ticket ratio|, in percentage points. We compute the share error for each run and then average over runs; this is larger than the error of the averaged shares, because in different runs different children are ahead. The cost of a decision is the time spent in \`pickproc()\`.`));
const CB = Object.values(N.crossboot);
add(P(`**Procedure.** We distinguish a *boot* — one build and boot of a kernel, in which a list of \`schedtest\` commands is run one after another — from a *setting*: the kernel parameters plus one \`schedtest\` command. Runs of the same setting are pooled whichever boot they were made in, so each setting is reported with one number throughout; MLFQ's \`mix\` workload, for example, was run in ${CB.length} boots (E1, E5), which gave ${CB.map((s) => pm(s, f1)).join(", ")} ms. Every experiment runs each of its settings in three boots, in an interleaved order — for E1, RR, PRIORITY, LOTTERY, MLFQ, RR, … — so that a slow boot cannot pass for a slow policy or a worse setting, and every error bar (one standard deviation over all runs, on every figure with several runs) includes the variation between boots. Each setting is run six to twelve times, except the reference runs of RR, lottery and MLFQ on the \`prio\` workload in E3, which run three times. Table ${nextT()} lists the experiments.`));
add(table(["Exp.", "Question", "Configurations", "Runs"], [
  ["E1", "Response, turnaround, waiting on fixed work", "4 policies × 3 boots × cpu 4×6, io 4×6, mix 6×4", "12"],
  ["E2", "Fairness, proportional share, lottery convergence", "4 policies × 3 boots × fair 4×100 and lottery 4×100 ticks; lottery at 10–200 ticks", "6–12"],
  ["E3", "Starvation and aging", "PRIORITY, aging off/2/5/10/20 ticks, × 3 boots, priorities 0/6/13/20, 300 ticks", "6"],
  ["E4", "A 10 ms tick", "4 policies × 3 boots, TICKCYCLES = 100,000, boost and aging scaled ×10", "6–12"],
  ["E5", "MLFQ quanta", "1/1/1, 1/2/4, 2/4/8, 1/4/16, 4/4/4 × 3 boots × mix and phase", "6–12"],
  ["E6", "MLFQ boost period", "none, 5, 10, 20, 40, 80 ticks × 3 boots × phase 6×6", "6"],
  ["E7", "Three CPUs", "4 policies × 3 boots × cpu 6×6, mix 9×4, fair 6 × 100 ticks, lottery 6 × 100 ticks", "6"],
  ["E8", "Cost of a scheduling decision", "4 policies × 3 boots × 2, 8, 16 CPU-bound processes", "6"],
  ["E9", "Gaming MLFQ, and the new rule's cost", "MLFQ original and new rule, and RR, × 3 boots × game 6 × 60 ticks; mix 6×4, mix 6×30, phase 6×6 under both rules", "6–12"],
], [0.07, 0.33, 0.49, 0.11], `Experiments: ${N.total.configs} boots, ${f0(N.total.runs)} runs.`));

// 5. Results
add(H1("5. Results"));
const lowShare = (p) => (p === "PRIORITY" ? A["5"] : A[p]).low_share.mean;
const ov8 = ovN.includes(8) ? 8 : ovN[Math.floor(ovN.length / 2)];
add(P(`Table ${nextT()} summarizes the main result of each experiment per policy; the subsections that follow discuss them with the figures.`, { keepNext: true }));
add(table(["Policy", "mix turn-around (ms)", "I/O wakeup, 0.1 s tick (ms)", "I/O wakeup, 10 ms tick (ms)", "Jain, equal shares (fair)", "Share error, tickets 1:2:3:4 (pts)", "Lower-priority share, prio (%)", `Decision cost, ${ov8} procs (µs)`],
  POL.map((p) => [p, f0(B[p].mix.turnaround.mean), f1(W[p][T1].mean), f1(W[p][T10].mean), f3(N.fair[p].jain.mean), f1(S[p].error_per_run.mean), f1(lowShare(p)), f1(ov[p][ov8].us.mean)]),
  [0.12, 0.12, 0.13, 0.13, 0.12, 0.13, 0.13, 0.12],
  "Summary per policy, one CPU, 0.1 s tick unless noted. Jain: CPU time of four children with equal entitlements over 100 ticks. Share error: per-run mean |share − ticket ratio| over 100 ticks, averaged over runs. Lower-priority share: CPU received by the children with priorities 6, 13 and 20 in 300 ticks (PRIORITY with aging after 5 ticks).",
  { numericFrom: 1 }));

add(H2("5.1 Response and turnaround"));
add(figure(FIG("fig_baseline.png"), 6.3, `Fixed-work workloads on one CPU (E1), mean and standard deviation over ${B.RR.cpu.turnaround.n} runs (${B.MLFQ.mix.turnaround.n} for MLFQ's mix, pooled with E5 and E9): \`cpu\` has 4 CPU-bound children with 6 units of work each, \`io\` 4 I/O-bound children with 6 bursts, \`mix\` 3 of each with 4. Values are shown for the bars the text discusses; Table ${nextT()} lists all of them.`));
add(table(["Policy", "cpu: turnaround", "cpu: response", "io: turnaround", "io: response", "mix: turnaround", "mix: response", "mix: waiting"],
  POL.map((p) => [p, pm(B[p].cpu.turnaround), pm(B[p].cpu.response), pm(B[p].io.turnaround), pm(B[p].io.response, f1), pm(B[p].mix.turnaround), pm(B[p].mix.response), pm(B[p].mix.waiting)]),
  [0.12, 0.14, 0.12, 0.12, 0.12, 0.14, 0.12, 0.12],
  `Averages of Figure ${lastF()} in milliseconds, ± one standard deviation over runs.`, { numericFrom: 1 }));
const lotMix = (1 - B.LOTTERY.mix.turnaround.mean / B.RR.mix.turnaround.mean) * 100;
const BN = N.baseline_norm;
const lotMixN = (1 - BN.LOTTERY.mix.mean / BN.RR.mix.mean) * 100;
// A difference counts only if it survives the correction for host speed and
// is larger than the spread of both policies' runs.
const lotMixReal = Math.sign(lotMix) === Math.sign(lotMixN) &&
  Math.abs(B.LOTTERY.mix.turnaround.mean - B.RR.mix.turnaround.mean) >
    Math.max(B.LOTTERY.mix.turnaround.sd, B.RR.mix.turnaround.sd);
const cpuT = (p) => B[p].cpu.turnaround;
const cpuSd = maxOf(POL.map((p) => cpuT(p).sd));
const finerHigher = minOf(["RR", "PRIORITY"].map((p) => cpuT(p).mean)) -
  maxOf(["LOTTERY", "MLFQ"].map((p) => cpuT(p).mean)) > cpuSd;
const rrPrio = Math.abs(cpuT("RR").mean - cpuT("PRIORITY").mean);
const below = (p, q) => cpuT(q).mean - cpuT(p).mean > Math.max(cpuT(p).sd, cpuT(q).sd);
const lotBelow = below("LOTTERY", "RR") && below("LOTTERY", "PRIORITY");
const mlfqBelow = below("MLFQ", "RR") && below("MLFQ", "PRIORITY");
add(P(`With only CPU-bound processes, RR and priority give an average turnaround of ${f0(cpuT("RR").mean)} and ${f0(cpuT("PRIORITY").mean)} ms. With equal priorities priority scheduling behaves exactly like RR, and the two ${rrPrio < cpuSd ? `agree within the spread (${f0(rrPrio)} ms apart)` : `differ by ${f0(rrPrio)} ms`}. ${lotBelow ? `Lottery's average is clearly lower, ${f0(cpuT("LOTTERY").mean)} ms (${f0(BN.LOTTERY.cpu.mean)} after correcting for each boot's speed, against ${f0(BN.RR.cpu.mean)} for RR). This is the textbook result for jobs of equal length: slicing the CPU finely lets all four progress together, so all four finish near the end, whereas lottery's runs of consecutive wins let some jobs finish early and pull the average down.` : `Lottery averages ${f0(cpuT("LOTTERY").mean)} ms.`} MLFQ's ${f0(cpuT("MLFQ").mean)} ms ${mlfqBelow ? "is also lower than RR's, as its 4-tick quanta at the bottom level let jobs finish earlier" : "lies within the spread of RR's (± " + f0(cpuT("RR").sd) + " ms), although its 4-tick bottom quanta should lower it in the same way"}. Lottery has by far the worst response time, ${f0(B.LOTTERY.cpu.response.mean)} ms, because a newly created process may lose several draws before it first runs.`));
add(P(`The \`mix\` workload is where the policies separate. MLFQ lowers the average turnaround by ${f0(turnGain)}% compared with RR (${f0(B.MLFQ.mix.turnaround.mean)} against ${f0(B.RR.mix.turnaround.mean)} ms) and the average waiting time from ${f0(B.RR.mix.waiting.mean)} to ${f0(B.MLFQ.mix.waiting.mean)} ms: the CPU-bound processes sink to the lower queues, and the I/O-bound ones stay near the top and are served as soon as they wake up (Section 5.4). Priority, which treats the two kinds of process alike, stays close to RR (${f0(B.PRIORITY.mix.turnaround.mean)} ms). ${lotMixReal ? `Lottery is ${f0(Math.abs(lotMix))}% ${lotMix > 0 ? "lower" : "higher"} than RR (${f0(B.LOTTERY.mix.turnaround.mean)} ms), still ${f0(Math.abs(lotMixN))}% after correcting each run for its boot's speed, with a much larger spread (± ${f0(B.LOTTERY.mix.turnaround.sd)} ms): its runs of wins let some CPU-bound children finish early, as in the \`cpu\` workload.` : `Lottery averages ${f0(B.LOTTERY.mix.turnaround.mean)} ms, ${f0(Math.abs(lotMix))}% ${lotMix > 0 ? "below" : "above"} RR, but with a spread of ± ${f0(B.LOTTERY.mix.turnaround.sd)} ms that difference is within what varies from run to run and boot to boot, so we draw no conclusion from it.`}`));

add(H2("5.2 Fairness and proportional share"));
add(figure(FIG("fig_share.png"), 6.3, `CPU share of four CPU-bound children holding 10, 20, 30 and 40 tickets over 100 ticks (E2); black bars mark the ticket ratio. Error bars: one standard deviation over runs (${S.LOTTERY.runs} runs for lottery, ${S.RR.runs} for the others).`));
add(P(`Only lottery scheduling responds to tickets (Figure ${lastF()}): averaged over ${S.LOTTERY.runs} runs the four children receive ${S.LOTTERY.shares.map(f1).join(", ")}% of the CPU for ideal shares of 10, 20, 30 and 40%. The share error of a single run is ${pm(S.LOTTERY.error_per_run, f1)} points; the error of the averaged shares is only ${f1(S.LOTTERY.error_of_mean)} points, since the deviations of different runs point in different directions. The other policies ignore tickets and split the CPU evenly (per-run share error ${f1(S.RR.error_per_run.mean)} points for RR, which is simply the distance between 25% and the ticket ratios).`));
add(figure(FIG("fig_converge_fair.png"), 6.3, `Left: lottery share error of a single run against run length (E2), mean and standard deviation over ${minOf(convKeys.map((k) => conv[k].n))}–${maxOf(convKeys.map((k) => conv[k].n))} runs; the gray line falls as 1/√n. Right: Jain's index of four CPU-bound children with equal tickets and priorities over 100 ticks (the \`fair\` workload, E2, ${N.fair.RR.jain.n} runs).`));
add(P(`Lottery is fair only on average, and Figure ${lastF()} (left) shows how long the average takes. The per-run share error falls from ${f1(conv[convKeys[0]].mean)} points over ${convKeys[0]} ticks to ${f1(conv[convKeys[convKeys.length - 1]].mean)} points over ${convKeys[convKeys.length - 1]} ticks — roughly as 1/√n in the number of draws, as the binomial model predicts. With one draw per 0.1 s tick, a process's share over a couple of seconds can be far from its ticket ratio; a deterministic proportional-share scheme such as stride scheduling [6], or the virtual-time accounting of CFS and EEVDF [9, 10], removes this variance. The same randomness shows with equal entitlements (Figure ${lastF()}, right): over 100 ticks, RR and priority give Jain indices of ${f3(N.fair.RR.jain.mean)} and ${f3(N.fair.PRIORITY.jain.mean)}, MLFQ ${f3(N.fair.MLFQ.jain.mean)}, and lottery ${f3(N.fair.LOTTERY.jain.mean)}, with one child receiving as little as ${f1(N.fair.LOTTERY.min_share)}% of the CPU instead of 25%.`));

add(H2("5.3 Starvation and aging"));
const agingRow = (a) => {
  const c = A[String(a)].children;
  const cell = (pr) => {
    const x = c[String(pr)];
    return `${f1(x.share)}% (${x.first_run_ticks === null ? "never ran" : "tick " + f1(x.first_run_ticks)})`;
  };
  return [a === 0 ? "off" : `${a} ticks`, `${f1(c["0"].share)}%`, cell(6), cell(13), cell(20)];
};
add(figure(FIG("fig_aging.png"), 6.3, `CPU share of each lower-priority child under PRIORITY in a 300-tick run, as the aging threshold varies (E3), mean and standard deviation over ${A["0"].low_share.n} runs. The priority-0 child receives the rest.`));
add(table(["Aging", "Priority 0", "Priority 6", "Priority 13", "Priority 20"],
  [0, 2, 5, 10, 20].map(agingRow), [0.12, 0.13, 0.25, 0.25, 0.25],
  "CPU share of each child in the prio workload over 300 ticks, and how many ticks after its creation each child first ran (mean over runs).", { numericFrom: 1 }));
const a5 = A["5"].children;
add(P(`With aging disabled, the three lower-priority children receive **${f1(A["0"].low_share.mean)}%** of the CPU over 300 ticks: the priority-0 child runs the whole time and the others never run at all. With aging, the shorter the threshold, the sooner and the more the others run: after 2 ticks the three together receive ${f1(A["2"].low_share.mean)}%, after 5 ticks ${f1(A["5"].low_share.mean)}%, after 10 ticks ${f1(A["10"].low_share.mean)}%, and after 20 ticks ${f1(A["20"].low_share.mean)}%. Table ${nextT() - 1} shows the cost of aging one level at a time. A child of priority p must age p levels, one per AGINGTICKS ticks, before it can compete with the priority-0 child; the counter advances at timer ticks, and the first tick comes on average half a tick after the child is created, so it first runs about p × AGINGTICKS − ½ ticks after its creation — with a 5-tick threshold at ticks ${f1(a5["6"].first_run_ticks)}, ${f1(a5["13"].first_run_ticks)} and ${f1(a5["20"].first_run_ticks)} for priorities 6, 13 and 20 (29.5, 64.5 and 99.5 predicted)${A["20"].children["20"].first_run_ticks === null ? ", and with a 20-tick threshold the priority-20 child, which needs about 400 ticks, never runs within the 300-tick run" : ""}. Because the aging boost is given up as soon as a process runs, the waiting processes get a turn now and then rather than an equal share, and the high-priority process keeps most of the CPU — which is what aging is for. RR, lottery and MLFQ ignore priorities and give the three children ${f1(A.RR.low_share.mean)}%, ${f1(A.LOTTERY.low_share.mean)}% and ${f1(A.MLFQ.low_share.mean)}%.`));

add(H2("5.4 Interactive response and the length of a tick"));
const wN = [...new Set(POL.map((p) => W[p][T1].n))].sort((a, b) => a - b);
add(figure(FIG("fig_wakeup.png"), 6.3, `Wakeup latency of the I/O-bound children in the mix workload with a 0.1 s tick (E1) and a 10 ms tick (E4), mean and standard deviation over ${W.RR[T1].n} runs${W.MLFQ[T1].n !== W.RR[T1].n ? ` (${W.MLFQ[T1].n} for MLFQ with a 0.1 s tick, pooled with E5 and E9)` : ""}.`));
const MB = N.mlfq_mix_boost, sm = N.sampling;
add(P(`Wakeup latency is the metric that matters for an interactive process. With a 0.1 s tick, an I/O-bound child that wakes up under RR waits ${f0(W.RR[T1].mean)} ms on average before it runs — about one whole tick of another process's time slice — and under priority ${f0(W.PRIORITY[T1].mean)} ms. Lottery averages ${f0(W.LOTTERY[T1].mean)} ms but spreads widely (± ${f0(W.LOTTERY[T1].sd)} ms): RR serves RUNNABLE processes strictly in table order, so a woken process waits until the cyclic scan reaches it, whereas under lottery a lucky draw can serve it at once and an unlucky run of draws can make it wait several ticks. MLFQ serves it in ${f1(W.MLFQ[T1].mean)} ms. ${MB.without_boost.n > 0 && MB.with_boost.n > 0 ? `MLFQ also varies from run to run (± ${f1(W.MLFQ[T1].sd)} ms), and we traced the spread to the boost: the ${MB.without_boost.n} runs during which no boost occurred averaged ${f1(MB.without_boost.mean)} ms, and the ${MB.with_boost.n} runs that spanned a boost tick ${f1(MB.with_boost.mean)} ms, because the boost lifts the CPU-bound children back into the top queue, where they compete with the interactive ones until they sink again.` : `MLFQ also varies from run to run (± ${f1(W.MLFQ[T1].sd)} ms), because a boost lifts the CPU-bound children back into the top queue, where they compete with the interactive ones until they sink again.`} With a 10 ms tick every policy improves, since no process holds the CPU for longer than one short tick without being checked: RR drops to ${f1(W.RR[T10].mean)} ms and MLFQ to ${f1(W.MLFQ[T10].mean)} ms.`));
add(P(`The finer tick also shows how misleading tick-based accounting is for short bursts. Averaged over the I/O-bound processes of E1, tick sampling charges each of them ${f1(sm[T1].tick_run_ms)} ms of running time while the time counter measures ${f1(sm[T1].counter_run_ms)} ms, and reports ${f0(sm[T1].tick_wait_ms)} ms of waiting against ${f0(sm[T1].counter_wait_ms)} ms measured. The sleeping time it reports is ${f0(sm[T1].tick_sleep_ms)} ms: \`pause(1)\` returns at the next tick, and \`wakeup()\` runs before the per-tick accounting, so a process that sleeps for less than a tick is always seen as RUNNABLE. With a 10 ms tick the running time is closer (${f1(sm[T10].tick_run_ms)} against ${f1(sm[T10].counter_run_ms)} ms), but waiting is still overstated. Fine-grained accounting was therefore necessary for every interactive metric in this report — and, as Section 5.6 shows, for MLFQ itself.`));

add(H2("5.5 Tuning MLFQ"));
const bN = boosts.map((b) => BO[b].wake.n);
add(figure(FIG("fig_boost.png"), 6.3, `MLFQ boost period (E6), phase workload: three CPU-bound children and three that compute and then turn interactive; ${minOf(bN)} runs each${maxOf(bN) !== minOf(bN) ? ` (${maxOf(bN)} for the default of 20 ticks, pooled with E5)` : ""}. Left: wakeup latency of the interactive phase. Right: share of the CPU taken by the CPU-bound children.`));
const shares = boosts.map((b) => BO[b].cpu_share.mean);
add(P(`The \`phase\` workload tests the second purpose of the boost. The phased children use their full allotment at first and sink to the bottom queue; when they turn interactive, only a boost brings them back up. Without a boost they stay at the bottom and wait ${f0(BO["0"].wake.mean)} ms per wakeup on average, with a worst case of ${f1(BO["0"].max_ms / 1000)} s (Figure ${lastF()}). A boost every ${bestBoost} ticks brings the average down to ${f0(BO[bestBoost].wake.mean)} ms. Boosting too often hurts again — every ${boosts[1]} ticks gives ${f0(BO[boosts[1]].wake.mean)} ms — because the CPU-bound children are lifted back to the top as well, where they compete with the interactive ones on equal terms; and a period of ${boosts[boosts.length - 1]} ticks, longer than the interactive phase, gives ${f0(BO[boosts[boosts.length - 1]].wake.mean)} ms, no better than no boost. The share taken by the CPU-bound children barely moves (${f1(minOf(shares))}–${f1(maxOf(shares))}%), so the boost buys responsiveness almost for free. We therefore made ${bestBoost} ticks the default; every other experiment uses it.`));
const qN = (k) => [...new Set(Object.keys(Q).map((q) => Q[q][k].n))].sort((a, b) => a - b).join("–");
add(figure(FIG("fig_quanta.png"), 6.3, `MLFQ quanta (E5): mean and standard deviation over ${qN("phase")} runs (phase) and ${qN("wake")} runs (mix); 1/2/4 is the default setting and is pooled with E1, E6 and E9. Left: wakeup latency in the interactive phase of the phase workload. Middle and right: wakeup latency of the I/O-bound children and turnaround of the CPU-bound children in the mix workload.`));
const q1 = ["1-1-1", "1-2-4", "1-4-16"].map((q) => Q[q].wake.mean);
const q111Better = Q["1-2-4"].phase.mean - Q["1-1-1"].phase.mean > Math.max(Q["1-1-1"].phase.sd, Q["1-2-4"].phase.sd) &&
  Q["1-1-1"].turn.mean <= Q["1-2-4"].turn.mean + Math.max(Q["1-1-1"].turn.sd, Q["1-2-4"].turn.sd);
add(P(`Figure ${lastF()} varies the quanta. The I/O-bound processes stay near the top, so their latency is governed by the top-level quantum: with a 1-tick top quantum they wait ${f0(minOf(q1))}–${f0(maxOf(q1))} ms, with 2/4/8 ${f0(Q["2-4-8"].wake.mean)} ms, and with a flat 4/4/4 ${f0(Q["4-4-4"].wake.mean)} ms. The CPU-bound processes pull the other way: 4/4/4 gives them by far the best turnaround (${f0(Q["4-4-4"].turn.mean)} against ${f0(Q["1-2-4"].turn.mean)} ms for 1/2/4), for the same reason RR has the worst turnaround in Section 5.1. On the phase workload the phased children wait in the lower levels until the next boost, and there the length of the CPU-bound children's slices decides how long each wakeup waits: ${f0(Q["1-1-1"].phase.mean)} ms for 1/1/1, ${f0(Q["1-2-4"].phase.mean)} for 1/2/4, ${f0(Q["1-4-16"].phase.mean)} for 1/4/16 and ${f0(Q["4-4-4"].phase.mean)} for 4/4/4. So the top-level quantum decides responsiveness, longer lower quanta cost processes whose behaviour has changed, and a long top quantum costs responsiveness while it helps CPU-bound turnaround. ${q111Better ? `On our workloads 1/1/1 is as good as 1/2/4 or better: it serves the phased processes sooner (${f0(Q["1-1-1"].phase.mean)} against ${f0(Q["1-2-4"].phase.mean)} ms) and costs the CPU-bound processes nothing measurable (${f0(Q["1-1-1"].turn.mean)} against ${f0(Q["1-2-4"].turn.mean)} ms). What it gives up is fewer context switches for long CPU-bound jobs — one per tick instead of one per four ticks at the bottom level — which our short runs barely exercise. We kept the textbook 1/2/4 as the default, but for a system that is mostly interactive 1/1/1 is a reasonable choice.` : `Between 1/1/1 and 1/2/4 our workloads show no clear difference; growing quanta mainly save context switches for long CPU-bound jobs, which our short runs barely exercise. We kept 1/2/4.`}`));

add(H2("5.6 Gaming MLFQ, and the fix"));
const RC = N.rule_cost;
const rcKeys = Object.keys(RC);
const rcN = rcKeys.flatMap((k) => [RC[k].original.wake.n, RC[k].strict.wake.n]);
add(figure(FIG("fig_game.png"), 6.3, `Left: the game workload (E9), three CPU-bound children and three gamers that compute for about a quarter of a tick and then sleep until the next tick, for 60 ticks; share of the CPU received by the CPU-bound children (${G.original.hog_share.n} runs each). The line marks their fair share: six processes that all want more than a sixth of the CPU should each get a sixth. Right: wakeup latency of the interactive processes under the original and the new rule, in mix with 4 and with 30 bursts per I/O-bound child and in the interactive phase of phase (${minOf(rcN)}–${maxOf(rcN)} runs).`));
add(P(`Figure ${lastF()} puts the gaming attack of Section 3.3 to the test. Six processes compete: three CPU-bound, and three gamers that each want about a quarter of the CPU and, since the three together fit well inside one tick, almost never hold it when a timer interrupt arrives. Every process wants more than a sixth of the CPU, so a fair scheduler gives each a sixth and the three CPU-bound children together half. Under RR, which gives a CPU-bound child a whole tick but a gamer only the quarter of a tick it asks for, they receive ${f1(G.RR.hog_share.mean)}%. Under MLFQ with the original rule the gamers keep the top queue and the CPU-bound children receive only ${f1(G.original.hog_share.mean)}%. Tick sampling charged each gamer ${f0(G.original.gamer_tick_run_ms)} ms of running time on average, while the time counter measured ${f0(G.original.gamer_counter_run_ms)} ms: a rule based on ticks saw ${gamerSeen < 0.5 ? "none" : f0(gamerSeen) + "%"} of what the gamers actually used. With the new rule, which charges the time counter's measurement to the level, the gamers are demoted like any other process and the CPU-bound children receive ${f1(G.strict.hog_share.mean)}%.`));
const rcDesc = (k) => `${pm(RC[k].original.wake, f1)} against ${pm(RC[k].strict.wake, f1)} ms`;
const rcSig = (k) => Math.abs(RC[k].strict.wake.mean - RC[k].original.wake.mean) > Math.max(RC[k].strict.wake.sd, RC[k].original.wake.sd);
const worse = rcKeys.filter((k) => rcSig(k) && RC[k].strict.wake.mean > RC[k].original.wake.mean);
const better = rcKeys.filter((k) => rcSig(k) && RC[k].strict.wake.mean < RC[k].original.wake.mean);
const rcName = { "mix 6x4": "mix with 4 bursts", "mix 6x30": "mix with 30 bursts", "phase 6x6": "phase" };
const rcVerdict = worse.length
  ? `The new rule is measurably slower on ${worse.map((k) => rcName[k]).join(" and ")}: that is the price of refusing to let any process keep the top queue for free, and allotments of several quanta, as OSTEP suggests, would reduce it.`
  : `The new rule is not measurably slower on any of them, so on our workloads it costs honest interactive processes nothing measurable.`;
const burst = sm[T1].counter_run_ms / 6;
const L30 = RC["mix 6x30"];
// Item: why could the new rule be faster?  Compare how much of the CPU-bound
// children's time is spent in the top queue under each rule.
const lvl0Less = L30.strict.cpu_lvl0_pct < L30.original.cpu_lvl0_pct;
// Did the CPU-bound children never reach level 2 under the original rule?
const neverL2 = L30.original.cpu_lvl_ms[2] < 0.05 * L30.original.cpu_lvl_ms.reduce((a, b) => a + b, 0);
add(P(`Does the new rule cost honest interactive processes anything? They too accumulate CPU time at their level, but the boost resets that count for every process, so what matters is what a process uses between two boosts. An I/O-bound child bursts at most once per tick, for about ${f1(burst)} ms, so in the 20 ticks between boosts it uses at most about ${f0(20 * burst)} ms — less than the top queue's 100 ms allotment however long it runs. Only a process whose bursts exceed 100/20 = 5 ms could run into the allotment. To check this over long runs we ran \`mix\` with 30 bursts per child, spanning several boost periods, besides the 4-burst \`mix\` of Section 5.1 and the \`phase\` workload. The interactive processes' wakeup latency under the original and the new rule is ${rcDesc("mix 6x4")} with 4 bursts, ${rcDesc("mix 6x30")} with 30 bursts, and ${rcDesc("phase 6x6")} in the interactive phase of \`phase\` (Figure ${lastF()}, right); at the end of the 30-burst runs ${f0(L30.strict.demoted_pct)}% of the I/O-bound children were below the top queue under the new rule and ${f0(L30.original.demoted_pct)}% under the original. ${rcVerdict}${better.length ? ` On ${better.map((k) => rcName[k]).join(" and ")} it is even slightly faster, by a margin just beyond the run-to-run spread.` : ""}${neverL2 ? ` The per-level accounting shows what the rule does change for honest processes. In the 30-burst runs the CPU-bound children spent ${f1(L30.original.cpu_lvl0_pct)}% of their CPU time in the top queue under the original rule and ${f1(L30.strict.cpu_lvl0_pct)}% under the new one — the same — but under the original rule they spent almost all the rest at level 1 (${f0(L30.original.cpu_lvl_ms[1])} ms each, ${f0(L30.original.cpu_lvl_ms[2])} ms at level 2) and under the new rule most of it at level 2 (${f0(L30.strict.cpu_lvl_ms[1])} and ${f0(L30.strict.cpu_lvl_ms[2])} ms). The original rule hardly ever demoted them from level 1: an interactive process woke up at almost every tick, preempted them before their two-tick quantum was used up, and every new dispatch started a fresh quantum — the gaming flaw, triggered by accident. Since the interactive processes stay at the top either way, this does not change their latency.` : ""} A process with bursts longer than 5 ms would pay for the new rule; allotments of several quanta, as OSTEP suggests, would reduce that. Our first version of the rule, which let processes overshoot the allotment by up to a tick (Section 3.3), raised the latency noticeably in a preliminary run, which is how we found that problem.`));

add(H2("5.7 Three CPUs"));
const M3 = N.smp3;
add(figure(FIG("fig_smp_lottery.png"), 6.3, `Lottery shares on one CPU (4 children, ${S.LOTTERY.runs} runs) and on three CPUs (6 children, ${M3.LOTTERY.lottery_error.n} runs), E2 and E7; black bars mark the ticket ratio, error bars one standard deviation.`));
add(P(`All four policies ran every workload on three CPUs without errors, which exercises the re-check in \`pickproc()\` heavily: in the \`cpu\` workload every CPU looks for work at every tick. Lottery still follows the tickets (Figure ${lastF()}, right). With six children holding tickets in the ratio 1:2:…:6 its per-run share error is ${f1(M3.LOTTERY.lottery_error.mean)} points — lower than on one CPU, since three CPUs make three draws per tick — but the extremes are compressed: the child with 1/21 of the tickets receives ${f1(M3.LOTTERY.lottery_shares[0])}% instead of 4.8%, and the one with 6/21 receives ${f1(M3.LOTTERY.lottery_shares[5])}% instead of 28.6%. A process can occupy at most one CPU, a third of the machine, and while the heavily ticketed children are already running on the other CPUs, the remaining draws can only go to the lightly ticketed ones; proportional share keeps its meaning only when the processes clearly outnumber the CPUs.`));
const fj = POL.map((p) => M3[p].fair_jain.mean);
add(P(`MLFQ keeps its advantage for interactive work (wakeup latency ${f1(M3.MLFQ.mix_wake.mean)} ms against ${f1(M3.RR.mix_wake.mean)} ms for RR in \`mix\` with nine processes). With six equal CPU-bound processes on three CPUs for 100 ticks (\`fair 6 100\`), Jain's index is ${POL.map((p) => `${f3(M3[p].fair_jain.mean)} for ${p === "PRIORITY" ? "priority" : p === "LOTTERY" ? "lottery" : p}`).join(", ")}${minOf(fj) >= 0.98 ? ": all four share the CPUs evenly" : ""}. (Fairness is measured with a fixed duration rather than with the fixed-work \`cpu\` workload, in which every process ends with the same CPU time whatever the policy.)`));

add(H2("5.8 The cost of a scheduling decision"));
add(figure(FIG("fig_overhead.png"), 6.3, "Mean time spent choosing the next process, measured with the time counter around `pickproc()` (E8); error bars: one standard deviation over 5 runs."));
// RR counts as cheapest only where its lead is larger than the spread.
const rrCheapest = ovN.filter((n) => POL.every((p) => p === "RR" ||
  ov.RR[n].us.mean + Math.max(ov.RR[n].us.sd, ov[p][n].us.sd) < ov[p][n].us.mean));
const rrNot = ovN.filter((n) => !rrCheapest.includes(n));
add(P(`Figure ${lastF()} shows the average time of one decision. ${rrCheapest.length ? `With ${andList(rrCheapest)} processes RR is cheapest` : "RR is not consistently cheapest"}, because it stops at the first RUNNABLE process after the last one it ran; with ${nmax} processes it needs ${f1(ov.RR[nmax].us.mean)} µs. Priority and MLFQ always scan all 64 slots to find the best candidate (${f1(ov.PRIORITY[nmax].us.mean)} and ${f1(ov.MLFQ[nmax].us.mean)} µs), and lottery scans them twice and draws a random number (${f1(ov.LOTTERY[nmax].us.mean)} µs). The averages include *idle* decisions — scans that find nothing RUNNABLE, for example while children are blocked on the disk at the end of a run — which make up ${f0(minOf(idleAll))}–${f0(maxOf(idleAll))}% of all decisions and cover the whole table under every policy. They are the larger share with few processes${rrNot.length ? `, which is why with ${andList(rrNot)} processes RR's early exit makes no clear difference (${f1(ov.RR[rrNot[0]].us.mean)} µs against ${minOf(POL.filter((p) => p !== "RR").map((p) => ov[p][rrNot[0]].us.mean)).toFixed(1)}–${maxOf(POL.filter((p) => p !== "RR").map((p) => ov[p][rrNot[0]].us.mean)).toFixed(1)} µs for the others)` : ""}; as processes are added their share falls, and so does the average, most of all for RR, whose busy decisions are the cheapest.`));
const ovAll = POL.flatMap((p) => ovN.map((n) => ov[p][n].us.mean));
add(P(`A decision spans roughly ${f0(minOf(ovAll) * 10)}–${f0(maxOf(ovAll) * 10)} counts of the time counter, so its 0.1 µs resolution is ample. The caveat is that under QEMU the counter follows the host's clock, so these numbers measure QEMU's emulation of the scan — dominated by the 64 lock acquisitions, which are expensive atomic operations under TCG — rather than what a RISC-V core would take. Even so they are small next to a 0.1 s tick: at one decision per tick, lottery spends about ${f2(ov.LOTTERY[nmax].us.mean / 1000)} ms in every 100 ms, ${f2(ov.LOTTERY[nmax].us.mean / 1000)}% of the CPU. On three CPUs the cost rises to ${f1(minOf(smpUs))}–${f1(maxOf(smpUs))} µs, because CPUs scanning the table at the same time contend for the same locks. A run queue per priority or per MLFQ level would make the choice constant-time and avoid most of the lock traffic; it is what production kernels do.`));

// 6. Discussion
add(H1("6. Discussion"));
add(P("**What we learned.**", { after: 40 }));
add(bullets([
  "The policy is the easy part. Most of the effort went into the rules that keep the policy correct on several CPUs — one lock at a time, re-checking the winner, and lock ordering against `tickslock` and `wait_lock` — and into measurement.",
  "Measurement changes what can be concluded, and what can be cheated. With tick-based numbers alone the I/O-bound processes appeared to use no CPU; the same blind spot let a gaming process monopolize MLFQ, and precise accounting fixed both.",
  "Textbook MLFQ needs additions to work as advertised: preemption at the tick boundary for interactive latency, CPU-time accounting per level against gaming — which only came for free once it respected the tick boundaries at which a process can actually be stopped — and protection for `init`, which a burst of new processes, all entering the top queue, could otherwise starve.",
  "Each policy trades one property for another: lottery trades short-term predictability for simple proportional share; priority trades fairness for control and needs aging to avoid starvation; MLFQ gives interactive processes much better responsiveness at little cost to the rest, but depends on its boost period, its quanta and its demotion rule.",
]));
add(P(`**Threats to validity.** All results come from QEMU's TCG emulator on one host, where the time counter follows the host clock and atomic operations are expensive, so absolute times — especially the cost of a decision — would differ on real RISC-V hardware; the comparisons between policies are what we rely on. Because the counter follows the host clock, the host's speed enters every time we measure: most boots ran within 10% of each other, but a boot now and then ran much slower (Section 4). We measure it at the start of every boot, and every experiment runs each setting in three interleaved boots, so the error bars include it, and we do not draw conclusions from differences within them. We avoided running other heavy work on the host during the measurements, but could not rule out background activity. The size of one unit of work (\`SPIN\` in \`schedtest\`) is specific to this host. Our workloads are synthetic; a real interactive program's bursts are less regular than \`pause(1)\`.`));
add(P(`**Limitations.** The scans are O(NPROC); \`getprocinfo()\` reports only live processes, so children measure themselves just before exiting; the policy is fixed at build time rather than switchable at run time; lottery draws a fresh ticket at every decision, which is exactly why its short-run shares vary; and the MLFQ allotment equals the quantum, where OSTEP suggests allotments of several quanta, which we did not explore; and aging raises a process one level per threshold, so the lowest priorities wait p × AGINGTICKS ticks before they can compete.`));

// 7. Changes since the proposal
add(H1("7. Changes Since the Proposal"));
add(P(`We completed everything planned in the proposal, including the stretch goals (MLFQ tuning, a 10 ms tick, three CPUs). Table ${nextT()} lists where the final work differs from the plan and why.`));
add(table(["Proposal", "Final report", "Reason"], [
  ["Three system calls", "Four: `getschedstat()` added", "Needed to measure the cost of a scheduling decision and to record the policy, its parameters and the random seed."],
  ["Accounting in ticks", "Ticks and the 0.1 µs time counter", "A 0.1 s tick cannot resolve interactive bursts (Section 5.4)."],
  ["MLFQ as in [4]", "Preemption at the tick boundary; demotion by CPU time per level; init never demoted", "Without the first, MLFQ's wakeup latency was worse than RR's; without the second, MLFQ could be gamed (Section 5.6); without the third, a burst of forks starved init (Section 3.5)."],
  ["Boost period to be tuned", "Default boost 20 ticks (was 40)", "The best period in the tuning experiment (Section 5.5); all experiments use it."],
  ["Response time = first run − creation", "Also wakeup latency after every sleep", "First-run response is decided mostly by fork order; wakeup latency is what an interactive user sees."],
  ["Share measured on fixed work", "Share workloads run to a common deadline; a `fair` workload for Jain's index", "With fixed work every process ends with the same CPU time whatever the policy."],
], [0.25, 0.33, 0.42], "Differences between the proposal and the final work."));
add(P(`**Response to feedback.** At the proposal talk the instructor's only question was whether we would modify the kernel itself; we did — the policies, the accounting and the system calls are all kernel changes (Section 3). The progress report received no comments, and at the presentation on November 24 the session ran out of time before questions. The changes below came instead from our own reviews of each draft against its data. (1) The host's speed differed between boots by enough to blur differences of a few percent between policies, so every boot now measures it first and every setting runs in three interleaved boots (Section 4). (2) The tuning experiment found a 20-tick boost period best while the main experiments used 40, so 20 became the default and every experiment was re-run (Section 5.5). (3) In the first gaming workload the three gamers together needed about one tick, so how often a tick caught one depended on the calibration; each now needs about a quarter of a tick (Section 5.6). (4) The aging runs lasted 60 ticks, less than the lowest priorities need to rise, and now last 300 (Section 5.3). (5) We added Jain's index on one CPU, a description of how the lottery generator is seeded, and the related work (Section 2.3).`));

// 8. Conclusion
add(H1("8. Conclusion and Future Work"));
add(P(`We extended xv6's round-robin scheduler with priority scheduling with aging, lottery scheduling and MLFQ, made them correct on several CPUs, built the accounting and tools the kernel lacked, and measured all four policies. The measurements confirm what we expected in the proposal — lottery tracks ticket ratios over long runs, MLFQ gives interactive processes by far the best response, and priority scheduling without aging starves low-priority work — and add what a paper treatment leaves out: how long lottery takes to converge, the boost period at which MLFQ works best, how tick-based accounting misleads, how MLFQ can be gamed and fixed, and what scheduling costs. Natural next steps are stride scheduling or virtual-time accounting to remove lottery's short-run variance, per-level run queues to remove the O(NPROC) scans, per-CPU queues with load balancing, and switching policies at run time through a system call.`));

// Team roles
add(H1("Team Roles"));
add(table(["Member", "Role", "Contributions"], [
  [MEMBERS[0], "Kernel", "Scheduling policies in `scheduler()` (`pickproc()`, `runproc()`), tick handling in `trap.c` and `sched_tick_*()`, locking and multi-core correctness, MLFQ tick-boundary preemption and the per-level CPU-time rule, the pseudo-random generator, `usertests` validation."],
  [MEMBERS[1], "Interfaces and evaluation", "System calls and `struct procinfo` / `schedstat`, `ps`, `schedtest` and its workloads (including the gaming workload), the time-counter accounting fields, the QEMU harness (`runexp.py`), data analysis and figures (`analyze.py`)."],
  ["Both", "", "Design decisions, testing, the proposal and progress report, the slides and presentation, and this report."],
], [0.25, 0.17, 0.58], "Division of work."));

// References
add(H1("References"));
[
  "[1] R. Cox, M. F. Kaashoek, and R. Morris, *xv6: a simple, Unix-like teaching operating system*, revision 5, MIT. https://pdos.csail.mit.edu/6.1810/",
  "[2] mit-pdos/xv6-riscv, GitHub repository, tag xv6-riscv-rev5. https://github.com/mit-pdos/xv6-riscv",
  "[3] C. A. Waldspurger and W. E. Weihl, \"Lottery Scheduling: Flexible Proportional-Share Resource Management,\" in *Proc. OSDI*, 1994.",
  "[4] R. H. Arpaci-Dusseau and A. C. Arpaci-Dusseau, *Operating Systems: Three Easy Pieces*, Ch. 8 (MLFQ) and Ch. 9 (Proportional Share).",
  "[5] R. Jain, D. Chiu, and W. Hawe, \"A Quantitative Measure of Fairness and Discrimination for Resource Allocation in Shared Computer Systems,\" DEC TR-301, 1984.",
  "[6] C. A. Waldspurger and W. E. Weihl, \"Stride Scheduling: Deterministic Proportional-Share Resource Management,\" MIT/LCS/TM-528, 1995.",
  "[7] I. Stoica and H. Abdel-Wahab, \"Earliest Eligible Virtual Deadline First: A Flexible and Accurate Mechanism for Proportional Share Resource Allocation,\" Technical Report TR-95-22, Old Dominion University, 1995.",
  "[8] J.-P. Lozi, B. Lepers, J. Funston, F. Gaud, V. Quéma, and A. Fedorova, \"The Linux Scheduler: a Decade of Wasted Cores,\" in *Proc. EuroSys*, 2016.",
  "[9] The Linux kernel documentation, \"CFS Scheduler,\" Documentation/scheduler/sched-design-CFS.rst.",
  "[10] The Linux kernel documentation, \"EEVDF Scheduler,\" Documentation/scheduler/sched-eevdf.rst. https://docs.kernel.org/scheduler/sched-eevdf.html",
  "[11] KernelNewbies, \"Linux 6.6\" (release notes, October 29, 2023), Section 1.1, \"New task scheduler: EEVDF.\" https://kernelnewbies.org/Linux_6.6",
].forEach((r) => add(P(r, { align: AlignmentType.LEFT, after: 60, indent: { left: 360, hanging: 360 } })));

// ------------------------------------------------------------------ document
const doc = new Document({
  creator: "OS Term Project team",
  title: "Beyond Round-Robin: Priority, Lottery, and MLFQ Schedulers in xv6 — Final Report",
  styles: {
    default: { document: { run: { font: BODY_FONT, size: BODY_SIZE } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: HEAD_FONT, size: 25, bold: true },
        paragraph: { spacing: { before: 240, after: 100 }, outlineLevel: 0, keepNext: true } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: HEAD_FONT, size: 22, bold: true },
        paragraph: { spacing: { before: 160, after: 60 }, outlineLevel: 1, keepNext: true } },
    ],
  },
  numbering: {
    config: [
      { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT,
        style: { paragraph: { indent: { left: 360, hanging: 240 } } } }] },
      { reference: "numbers", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT,
        style: { paragraph: { indent: { left: 360, hanging: 300 } } } }] },
    ],
  },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1134, bottom: 1134, left: 1247, right: 1247 },
      },
    },
    footers: {
      default: new Footer({ children: [new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ children: [PageNumber.CURRENT], size: 18 })],
      })] }),
    },
    children: body,
  }],
});

const out = path.join(HERE, "Final_Report_xv6_Scheduling.docx");
Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(out, buf); console.log("wrote", out); });
