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
// Placeholder the team fills in once the repository is public.
const REPO = "[repository URL]";

const f0 = (x) => Math.round(x).toLocaleString("en-US");
const f1 = (x) => Number(x).toFixed(1);
const f2 = (x) => Number(x).toFixed(2);
const f3 = (x) => Number(x).toFixed(3);
const pm = (s, f = f0) => `${f(s.mean)} ± ${f(s.sd)}`;
const POL = ["RR", "PRIORITY", "LOTTERY", "MLFQ"];
const B = N.baseline, W = N.wake, S = N.share, Q = N.quanta, BO = N.boost, G = N.game, A = N.aging;
const T1 = "0.1 s", T10 = "10 ms";
const minOf = (xs) => Math.min(...xs), maxOf = (xs) => Math.max(...xs);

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
  children: [new TextRun({ text: "Team: [Member 1 Name, Student ID]  ·  [Member 2 Name, Student ID]  ·  Submitted: December 29, 2026", size: 20 })],
  alignment: AlignmentType.CENTER, spacing: { after: 40 },
}));
add(new Paragraph({
  children: [new TextRun({ text: `Code and data: ${REPO}`, size: 20 })],
  alignment: AlignmentType.CENTER, spacing: { after: 200 },
  border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 8 } },
}));

// Abstract.
add(new Paragraph({ children: [new TextRun({ text: "Abstract", bold: true, font: HEAD_FONT, size: 22 })], spacing: { after: 60 } }));
add(P(`xv6, MIT's teaching operating system, schedules processes round-robin with a one-tick quantum and keeps no record of how processes use the CPU. We added three policies to the RISC-V version of xv6 — priority scheduling with aging, lottery scheduling, and a three-level feedback queue (MLFQ) with a periodic boost — selectable at build time next to the original round-robin (RR), together with per-process accounting at tick and at 0.1 µs resolution, four system calls, a \`ps\` command, a workload generator, and a harness that runs the whole evaluation under QEMU. Over ${f0(N.total.runs)} runs (${f0(N.total.procs)} process records, ${N.total.configs} kernel configurations) we find that lottery scheduling gives CPU shares of ${S.LOTTERY.shares.map(f1).join(" / ")}% for tickets in the ratio 1:2:3:4; that priority scheduling without aging starves every lower-priority process; and that MLFQ cuts the wakeup latency of interactive processes from ${f0(W.RR[T1].mean)} ms under RR to ${f0(W.MLFQ[T1].mean)} ms, with the best boost period near ${bestBoost} ticks. We also show that the textbook MLFQ demotion rule can be gamed — a process that sleeps just before each timer tick keeps the top queue and is charged no CPU time at all by tick sampling — and fix it by charging CPU time per level with the time counter. All four kernels pass xv6's \`usertests\` on three CPUs.`));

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
add(P(`Production kernels have moved from these textbook policies to deterministic proportional share. Linux's Completely Fair Scheduler (CFS), introduced in 2.6.23 in 2007 [9], charges each task *virtual runtime* — CPU time scaled by its weight — and always runs the task with the least, kept in a red-black tree; this is proportional share without lottery's randomness, close in spirit to stride scheduling [6]. Since Linux 6.6 (2023) the policy is EEVDF [7], which adds a virtual deadline to each task so that latency-sensitive tasks with short slices are served sooner without being given more CPU — the same latency problem MLFQ attacks with queues and boosts. The BSD and Solaris schedulers discussed in [4] derive priority from recent CPU usage, as MLFQ does, and OSTEP [4] describes both the gaming attack on MLFQ that we reproduce and the accounting rule that prevents it. On multicore machines, Lozi et al. [8] found that Linux's per-core run queues and load balancing left cores idle while threads waited ("a decade of wasted cores"); xv6's single shared process table cannot have that problem, but pays for it in lock contention (Section 5.8). We do not propose a new policy; our contribution is to implement the classic ones side by side in one small kernel, measure them with the same instruments, and fix one weakness along the way.`));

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
  ["`tools/` (new)", "`runexp.py` runs the evaluation under QEMU; `analyze.py` and `design_figure.py` draw the figures."],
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
add(P(`**MLFQ.** Three queues with quanta of 1, 2 and 4 ticks by default. New processes start in the top queue, and every \`BOOSTTICKS\` ticks (20 by default, the best value in Section 5.5) every process returns to the top. Two refinements go beyond the design in our proposal. First, when the running process is below the top queue and some process is waiting in a higher queue, \`sched_tick_proc()\` makes it yield at the next tick instead of finishing a quantum of up to four ticks; without this an interactive process that wakes up could wait longer than under plain RR. Second, the demotion rule. The textbook rule we first implemented — a process that uses its whole quantum drops a level, one that blocks first keeps its level — can be gamed: a process that always sleeps just before the quantum runs out stays at the top forever. In a tick-driven kernel it is even easier, because a process is only charged when a timer interrupt catches it running, so one that always sleeps just before the tick is never charged at all. Following OSTEP's improved rule [4], we now add up the CPU time a process uses at a level across sleeps, measured with the time counter in \`runproc()\`, and demote it once that reaches the level's allotment (its quantum), however the time was spent. Because a running process can only be stopped at a tick, \`sched_tick_proc()\` stops it at the tick if running on to the next one would exceed the allotment; our first version waited until the allotment was actually exceeded, which let a process dispatched part-way through a tick overshoot by almost a whole tick and kept CPU-bound processes in the upper queues twice as long. The old rule remains available as \`MLFQSTRICT=0\`; Section 5.6 compares the two.`));

add(H2("3.4 Accounting and system calls"));
add(P(`Each process records its creation, first-dispatch and exit ticks and the ticks it spent running, waiting and sleeping, as planned. A 0.1 s tick is far too coarse for interactive processes, whose CPU bursts last a few milliseconds (Section 5.4), so we also account in cycles of the RISC-V time counter (10 MHz under QEMU, 0.1 µs per count). Every place that makes a process RUNNABLE goes through \`make_runnable()\`, which stamps the time and notes whether the process is coming out of \`sleep()\`; \`runproc()\` adds the time since that stamp to the process's waiting time and, after a wakeup, to its *wakeup latency*, and adds the time until the process gives the CPU back to its running time. Table 2 lists the system calls.`));
add(table(["System call", "Purpose"], [
  ["`int setpriority(int pid, int prio)`", "Set the base priority (0–20) of a process, `pid` 0 meaning the caller; returns the old value."],
  ["`int settickets(int pid, int n)`", "Set the lottery tickets of a process; returns the old value."],
  ["`int getprocinfo(struct procinfo *buf, int nmax)`", "Copy scheduling state and accounting of every live process; returns the count. Used by `ps` and `schedtest`."],
  ["`int getschedstat(struct schedstat *st)`", "Policy, parameters, random seed, the number of scheduling decisions, the time they took, and context switches."],
], [0.42, 0.58], "System calls added."));

add(H2("3.5 Workloads, harness and testing"));
add(P(`\`schedtest\` forks children of four kinds: *CPU-bound* ones spin in a tight loop; *I/O-bound* ones compute for about 5 ms and then \`pause(1)\`, imitating an interactive program waiting for input; *phased* ones are CPU-bound for a while and then turn I/O-bound; *gamers* compute for about 0.4 tick and sleep until the next tick. Fixed-work workloads (\`cpu\`, \`io\`, \`mix\`) measure turnaround, response and waiting time. Fixed-duration workloads (\`fair\`, \`lottery\`, \`prio\`, \`game\`, \`phase\`) run every child until the same deadline, so the CPU each child gets is decided by the policy rather than by how much work it was given. Each child reads its own accounting with \`getprocinfo()\` just before exiting and leaves it in a file for the parent. \`tools/runexp.py\` builds each kernel configuration, boots it under QEMU, types the commands at the shell, waits for the prompt, and collects the machine-readable lines \`schedtest -c\` prints; \`tools/analyze.py\` turns them into the figures below.`));
add(P(`**Testing.** Each of the four kernels passes xv6's full \`usertests\` suite on three CPUs, and none of the ${f0(N.total.runs)} runs of the evaluation hit a kernel panic or an unexpected trap. The harness also caught a bug in our own tool: the first version sent the children's reports through one pipe, and because xv6's \`pipewrite()\` is not atomic once the 512-byte buffer is full, reports from 16 children finishing together interleaved and crashed the parent. We moved to one file per child and re-ran every experiment. A second flaw was in the experiment design: each child of the \`prio\` workload used to set its own priority, which it could only do once it had been scheduled — so a low-priority child that never ran kept the inherited priority 10. The parent now sets every child's priority (and, for \`lottery\`, its tickets) right after \`fork()\`.`));

// 4. Methodology
add(H1("4. Evaluation Methodology"));
add(P(`**Platform and code.** All measurements were taken on our own machine: an AMD Ryzen 9 9900X running Windows 11 with WSL 2 (Ubuntu 24.04), QEMU 8.2.2 (TCG) emulating the \`virt\` machine with 128 MB, and \`riscv64-linux-gnu-gcc\` 13.3. The code and all raw results are in our repository (${REPO}), branch \`sched-project\`; the kernel measured is commit \`${COMMIT}\` of that repository, which is upstream \`xv6-riscv-rev5\` (\`${UPSTREAM}\`) plus our changes. Unless stated otherwise xv6 runs on **one CPU** with the default 0.1 s tick, MLFQ quanta 1/2/4 ticks, a boost every 20 ticks and the new demotion rule, and aging after 5 ticks. One unit of \`schedtest\` work is about one tick of CPU time on this host.`));
add(P(`**Metrics.** *Turnaround* is exit minus creation; *response* is first dispatch minus creation; *waiting* is time RUNNABLE but not running; *wakeup latency* is the delay between a sleeping process being woken and running, averaged over all wakeups of the interactive processes of a run; *CPU share* is a process's running time over the total. All come from the time counter. For fairness among processes with equal entitlements we use Jain's index J = (Σx)² / (n·Σx²) [5] over the CPU time of each process; for proportional share the *share error* of a run is the mean over its children of |share − ticket ratio|, in percentage points. We compute the share error for each run and then average over runs; this is larger than the error of the averaged shares, because in different runs different children are ahead. The cost of a decision is the time spent in \`pickproc()\`.`));
add(P(`**Procedure.** Each configuration is one boot of a freshly built kernel; the key comparisons are repeated at least five times, and those with high variance ten times. Runs of the same kernel configuration and command are pooled whichever experiment they were run for, so each setting is reported with one number throughout (for example, MLFQ's \`mix\` workload appears in E1, E5 and E9). Every figure shows the mean and, where there are several runs, error bars of one standard deviation. Table ${nextT()} lists the experiments.`));
add(table(["Exp.", "Question", "Configurations", "Runs"], [
  ["E1", "Response, turnaround, waiting on fixed work", "4 policies × cpu 4×6, io 4×6, mix 6×4", "10"],
  ["E2", "Fairness, proportional share, lottery convergence", "4 policies × fair 4×100 and lottery 4×100 ticks; lottery at 10–200 ticks", "5–10"],
  ["E3", "Starvation and aging", "PRIORITY, aging off/2/5/10/20 ticks, priorities 0/6/13/20, 300 ticks", "5"],
  ["E4", "A 10 ms tick", "4 policies, TICKCYCLES = 100,000, boost and aging scaled ×10", "5–10"],
  ["E5", "MLFQ quanta", "1/1/1, 1/2/4, 2/4/8, 1/4/16, 4/4/4 × mix and phase", "5–10"],
  ["E6", "MLFQ boost period", "none, 5, 10, 20, 40, 80 ticks × phase 6×6", "5"],
  ["E7", "Three CPUs", "4 policies × cpu 6×6, mix 9×4, lottery 6 × 100 ticks", "5"],
  ["E8", "Cost of a scheduling decision", "4 policies × 2, 8, 16 CPU-bound processes", "5"],
  ["E9", "Gaming MLFQ", "MLFQ original and new rule, RR × game 6 × 60 ticks; mix under both rules", "3–10"],
], [0.07, 0.33, 0.49, 0.11], `Experiments: ${N.total.configs} configurations, ${f0(N.total.runs)} runs.`));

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
add(figure(FIG("fig_baseline.png"), 6.3, `Fixed-work workloads on one CPU (E1), mean of ${B.RR.cpu.turnaround.n} runs: \`cpu\` has 4 CPU-bound children with 6 units of work each, \`io\` 4 I/O-bound children with 6 bursts, \`mix\` 3 of each with 4. Values are shown for the bars the text discusses; Table ${nextT()} lists all of them.`));
add(table(["Policy", "cpu: turnaround", "cpu: response", "io: turnaround", "io: response", "mix: turnaround", "mix: response", "mix: waiting"],
  POL.map((p) => [p, pm(B[p].cpu.turnaround), f0(B[p].cpu.response.mean), f0(B[p].io.turnaround.mean), f1(B[p].io.response.mean), pm(B[p].mix.turnaround), f0(B[p].mix.response.mean), f0(B[p].mix.waiting.mean)]),
  [0.13, 0.15, 0.1, 0.12, 0.1, 0.15, 0.12, 0.13],
  `Averages of Figure ${lastF()} in milliseconds (± one standard deviation over runs).`, { numericFrom: 1 }));
add(P(`With only CPU-bound processes, RR and priority have the *highest* average turnaround, ${f0(B.RR.cpu.turnaround.mean)} and ${f0(B.PRIORITY.cpu.turnaround.mean)} ms, against ${f0(B.LOTTERY.cpu.turnaround.mean)} ms for lottery and ${f0(B.MLFQ.cpu.turnaround.mean)} ms for MLFQ. This is the textbook result for jobs of equal length: slicing the CPU finely lets all four progress together, so all four finish near the end, whereas MLFQ's 4-tick quanta at the bottom level, and lottery's runs of consecutive wins, let some jobs finish early and pull the average down. (With equal priorities, priority scheduling degenerates into RR.) Lottery has by far the worst response time, ${f0(B.LOTTERY.cpu.response.mean)} ms, because a newly created process may lose several draws before it first runs.`));
add(P(`The \`mix\` workload is where the policies separate. MLFQ lowers the average turnaround by ${f0(turnGain)}% compared with RR (${f0(B.MLFQ.mix.turnaround.mean)} against ${f0(B.RR.mix.turnaround.mean)} ms) and the average waiting time from ${f0(B.RR.mix.waiting.mean)} to ${f0(B.MLFQ.mix.waiting.mean)} ms: the CPU-bound processes sink to the lower queues, and the I/O-bound ones stay near the top and are served as soon as they wake up (Section 5.4). Priority and lottery treat the two kinds of process alike and stay close to RR (${f0(B.PRIORITY.mix.turnaround.mean)} and ${f0(B.LOTTERY.mix.turnaround.mean)} ms).`));

add(H2("5.2 Fairness and proportional share"));
add(figure(FIG("fig_share.png"), 6.3, `CPU share of four CPU-bound children holding 10, 20, 30 and 40 tickets over 100 ticks (E2); black bars mark the ticket ratio. Error bars: one standard deviation over runs (${S.LOTTERY.runs} runs for lottery, ${S.RR.runs} for the others).`));
add(P(`Only lottery scheduling responds to tickets (Figure ${lastF()}): averaged over ${S.LOTTERY.runs} runs the four children receive ${S.LOTTERY.shares.map(f1).join(", ")}% of the CPU for ideal shares of 10, 20, 30 and 40%. The share error of a single run is ${pm(S.LOTTERY.error_per_run, f1)} points; the error of the averaged shares is only ${f1(S.LOTTERY.error_of_mean)} points, since the deviations of different runs point in different directions. The other policies ignore tickets and split the CPU evenly (per-run share error ${f1(S.RR.error_per_run.mean)} points for RR, which is simply the distance between 25% and the ticket ratios).`));
add(figure(FIG("fig_converge_fair.png"), 6.3, `Left: lottery share error of a single run against run length (E2), mean and standard deviation over 5–10 runs; the gray line falls as 1/√n. Right: Jain's index of four CPU-bound children with equal tickets and priorities over 100 ticks (the \`fair\` workload, E2).`));
add(P(`Lottery is fair only on average, and Figure ${lastF()} (left) shows how long the average takes. The per-run share error falls from ${f1(conv[convKeys[0]].mean)} points over ${convKeys[0]} ticks to ${f1(conv[convKeys[convKeys.length - 1]].mean)} points over ${convKeys[convKeys.length - 1]} ticks — roughly as 1/√n in the number of draws, as the binomial model predicts. With one draw per 0.1 s tick, a process's share over a couple of seconds can be far from its ticket ratio; a deterministic proportional-share scheme such as stride scheduling [6], or the virtual-time accounting of CFS and EEVDF [7, 9], removes this variance. The same randomness shows with equal entitlements (Figure ${lastF()}, right): over 100 ticks, RR and priority give Jain indices of ${f3(N.fair.RR.jain.mean)} and ${f3(N.fair.PRIORITY.jain.mean)}, MLFQ ${f3(N.fair.MLFQ.jain.mean)}, and lottery ${f3(N.fair.LOTTERY.jain.mean)}, with one child receiving as little as ${f1(N.fair.LOTTERY.min_share)}% of the CPU instead of 25%.`));

add(H2("5.3 Starvation and aging"));
const agingRow = (a) => {
  const c = A[String(a)].children;
  const cell = (pr) => {
    const x = c[String(pr)];
    return `${f1(x.share)}% (${x.first_run_ms === null ? "never ran" : "first run " + f1(x.first_run_ms / 1000) + " s"})`;
  };
  return [a === 0 ? "off" : `${a} ticks`, `${f1(c["0"].share)}%`, cell(6), cell(13), cell(20)];
};
add(figure(FIG("fig_aging.png"), 6.3, `CPU share of each lower-priority child under PRIORITY in a 300-tick run, as the aging threshold varies (E3, ${A["0"].low_share.n} runs each). The priority-0 child receives the rest.`));
add(table(["Aging", "Priority 0", "Priority 6", "Priority 13", "Priority 20"],
  [0, 2, 5, 10, 20].map(agingRow), [0.12, 0.13, 0.25, 0.25, 0.25],
  "CPU share of each child in the prio workload over 300 ticks, and when each child first ran (mean over runs).", { numericFrom: 1 }));
add(P(`With aging disabled, the three lower-priority children receive **${f1(A["0"].low_share.mean)}%** of the CPU over 300 ticks: the priority-0 child runs the whole time and the others never run at all. With aging the shorter the threshold, the sooner and the more the others run: after 2 ticks the three together receive ${f1(A["2"].low_share.mean)}%, after 5 ticks ${f1(A["5"].low_share.mean)}%, after 10 ticks ${f1(A["10"].low_share.mean)}%, and after 20 ticks ${f1(A["20"].low_share.mean)}%. Table ${nextT() - 1} shows the cost of aging one level at a time: a child of priority p first runs after about p × AGINGTICKS ticks of waiting — with a 5-tick threshold after ${f1(A["5"].children["6"].first_run_ms / 1000)}, ${f1(A["5"].children["13"].first_run_ms / 1000)} and ${f1(A["5"].children["20"].first_run_ms / 1000)} s for priorities 6, 13 and 20 — ${A["20"].children["20"].first_run_ms === null ? "and with a 20-tick threshold the priority-20 child, which needs 400 ticks, never runs within the 300-tick run" : "so the priority-20 child first runs much later than the priority-6 one"}. Because the boost is given up as soon as a process runs, the waiting processes get a turn now and then rather than an equal share, and the high-priority process keeps most of the CPU — which is what aging is for. RR, lottery and MLFQ ignore priorities and give the three children ${f1(A.RR.low_share.mean)}%, ${f1(A.LOTTERY.low_share.mean)}% and ${f1(A.MLFQ.low_share.mean)}%.`));

add(H2("5.4 Interactive response and the length of a tick"));
add(figure(FIG("fig_wakeup.png"), 6.3, `Wakeup latency of the I/O-bound children in the mix workload with a 0.1 s tick (E1) and a 10 ms tick (E4), mean and standard deviation over ${W.RR[T1].n} runs.`));
const MB = N.mlfq_mix_boost, sm = N.sampling;
add(P(`Wakeup latency is the metric that matters for an interactive process. With a 0.1 s tick, an I/O-bound child that wakes up under RR waits ${f0(W.RR[T1].mean)} ms on average before it runs — about one whole tick of another process's time slice; priority and lottery are similar (${f0(W.PRIORITY[T1].mean)} and ${f0(W.LOTTERY[T1].mean)} ms). MLFQ serves it in ${f1(W.MLFQ[T1].mean)} ms. ${MB.without_boost.n > 0 && MB.with_boost.n > 0 ? `MLFQ varies more from run to run (standard deviation ${f1(W.MLFQ[T1].sd)} ms), and we traced the spread to the boost: the ${MB.without_boost.n} runs during which no boost occurred averaged ${f1(MB.without_boost.mean)} ms, and the ${MB.with_boost.n} runs that spanned a boost tick ${f1(MB.with_boost.mean)} ms, because the boost lifts the CPU-bound children back into the top queue, where they compete with the interactive ones until they sink again.` : `MLFQ varies more from run to run (standard deviation ${f1(W.MLFQ[T1].sd)} ms), because a boost lifts the CPU-bound children back into the top queue, where they compete with the interactive ones until they sink again.`} With a 10 ms tick every policy improves, since no process holds the CPU for longer than one short tick without being checked: RR drops to ${f1(W.RR[T10].mean)} ms and MLFQ to ${f1(W.MLFQ[T10].mean)} ms.`));
add(P(`The finer tick also shows how misleading tick-based accounting is for short bursts. Averaged over the I/O-bound processes of E1, tick sampling charges each of them ${f1(sm[T1].tick_run_ms)} ms of running time while the time counter measures ${f1(sm[T1].counter_run_ms)} ms, and reports ${f0(sm[T1].tick_wait_ms)} ms of waiting against ${f0(sm[T1].counter_wait_ms)} ms measured. The sleeping time it reports is ${f0(sm[T1].tick_sleep_ms)} ms: \`pause(1)\` returns at the next tick, and \`wakeup()\` runs before the per-tick accounting, so a process that sleeps for less than a tick is always seen as RUNNABLE. With a 10 ms tick the running time is close (${f1(sm[T10].tick_run_ms)} against ${f1(sm[T10].counter_run_ms)} ms), but waiting is still overstated. Fine-grained accounting was therefore necessary for every interactive metric in this report — and, as Section 5.6 shows, for MLFQ itself.`));

add(H2("5.5 Tuning MLFQ"));
add(figure(FIG("fig_boost.png"), 6.3, `MLFQ boost period (E6), phase workload: three CPU-bound children and three that compute and then turn interactive; ${BO["0"].wake.n} runs each. Left: wakeup latency of the interactive phase. Right: share of the CPU taken by the CPU-bound children.`));
const shares = boosts.map((b) => BO[b].cpu_share.mean);
add(P(`The \`phase\` workload tests the second purpose of the boost. The phased children use their full allotment at first and sink to the bottom queue; when they turn interactive, only a boost brings them back up. Without a boost they stay at the bottom and wait ${f0(BO["0"].wake.mean)} ms per wakeup on average, with a worst case of ${f1(BO["0"].max_ms / 1000)} s (Figure ${lastF()}). A boost every ${bestBoost} ticks brings the average down to ${f0(BO[bestBoost].wake.mean)} ms. Boosting too often hurts again — every ${boosts[1]} ticks gives ${f0(BO[boosts[1]].wake.mean)} ms — because the CPU-bound children are lifted back to the top as well, where they compete with the interactive ones on equal terms; and a period of ${boosts[boosts.length - 1]} ticks, longer than the interactive phase, is ${f0(BO[boosts[boosts.length - 1]].wake.mean)} ms, no better than no boost. The share taken by the CPU-bound children barely moves (${f1(minOf(shares))}–${f1(maxOf(shares))}%), so the boost buys responsiveness almost for free. We therefore made ${bestBoost} ticks the default; every other experiment uses it.`));
add(figure(FIG("fig_quanta.png"), 6.3, "MLFQ quanta (E5): mean and standard deviation over 5 (phase) and 10 (mix) runs. Left: wakeup latency in the interactive phase of the phase workload. Middle and right: wakeup latency of the I/O-bound children and turnaround of the CPU-bound children in the mix workload."));
const q1 = ["1-1-1", "1-2-4", "1-4-16"].map((q) => Q[q].wake.mean);
add(P(`Figure ${lastF()} varies the quanta. The I/O-bound processes stay near the top, so their latency is governed by the top-level quantum: with a 1-tick top quantum they wait ${f0(minOf(q1))}–${f0(maxOf(q1))} ms, with 2/4/8 ${f0(Q["2-4-8"].wake.mean)} ms, and with a flat 4/4/4 ${f0(Q["4-4-4"].wake.mean)} ms. The CPU-bound processes pull the other way: 4/4/4 gives them by far the best turnaround (${f0(Q["4-4-4"].turn.mean)} against ${f0(Q["1-2-4"].turn.mean)} ms for 1/2/4), for the same reason RR has the worst turnaround in Section 5.1. On the phase workload the ordering is the same: ${f0(Q["1-1-1"].phase.mean)} ms for 1/1/1, ${f0(Q["1-2-4"].phase.mean)} for 1/2/4, ${f0(Q["1-4-16"].phase.mean)} for 1/4/16 and ${f0(Q["4-4-4"].phase.mean)} for 4/4/4, since a phased process has to work its way back up through the lower levels' longer quanta. So the top-level quantum decides responsiveness, and short quanta cost CPU-bound turnaround. Between 1/1/1 and 1/2/4 our workloads show no clear difference; growing quanta mainly save context switches for long CPU-bound jobs, which our short runs barely exercise. We kept 1/2/4.`));

add(H2("5.6 Gaming MLFQ, and the fix"));
add(figure(FIG("fig_game.png"), 6.3, `Left: the game workload (E9), three CPU-bound children and three gamers that compute for 0.4 tick and then sleep until the next tick, for 60 ticks; share of the CPU received by the CPU-bound children. Right: what the new rule costs interactive processes in the mix workload. Mean and standard deviation over ${G.original.hog_share.n}–${G.mix_wake.original.n} runs.`));
add(P(`Figure ${lastF()} puts the gaming attack of Section 3.3 to the test. Six processes compete: three CPU-bound, and three gamers that each want 40% of the CPU but never hold it when a timer interrupt arrives. Under RR the CPU-bound children receive ${f1(G.RR.hog_share.mean)}% of the CPU. Under MLFQ with the original rule the gamers keep the top queue and the CPU-bound children receive only ${f1(G.original.hog_share.mean)}%. Tick sampling charged each gamer ${f0(G.original.gamer_tick_run_ms)} ms of running time on average, while the time counter measured ${f0(G.original.gamer_counter_run_ms)} ms: a rule based on ticks saw ${f0(100 * G.original.gamer_tick_run_ms / G.original.gamer_counter_run_ms)}% of what the gamers actually used. With the new rule, which charges the time counter's measurement to the level, the gamers are demoted like any other process and the CPU-bound children receive ${f1(G.strict.hog_share.mean)}%.`));
const costDiff = G.mix_wake.strict.mean - G.mix_wake.original.mean;
const costNoise = Math.max(G.mix_wake.strict.sd, G.mix_wake.original.sd);
add(P(`Does the new rule cost honest interactive processes anything? They too accumulate CPU time at their level, a few milliseconds per burst, so they could be demoted between boosts. In the \`mix\` workload the I/O-bound children's wakeup latency is ${pm(G.mix_wake.original, f1)} ms under the original rule and ${pm(G.mix_wake.strict, f1)} ms under the new one (Figure ${lastF()}, right)${Math.abs(costDiff) < costNoise ? " — a difference well inside the run-to-run spread, so on this workload the rule costs nothing measurable" : ` — ${f1(Math.abs(costDiff))} ms ${costDiff > 0 ? "more" : "less"}`}. An interactive process that needs a few milliseconds per burst stays far below the 100 ms allotment of the top queue between two boosts. Our first version of the rule, which let processes overshoot the allotment by up to a tick (Section 3.3), did raise the latency noticeably in a preliminary run, which is how we found that problem.`));

add(H2("5.7 Three CPUs"));
const M3 = N.smp3;
add(figure(FIG("fig_smp_lottery.png"), 6.3, "Lottery shares on one CPU (4 children) and on three CPUs (6 children), E2 and E7; black bars mark the ticket ratio."));
add(P(`All four policies ran every workload on three CPUs without errors, which exercises the re-check in \`pickproc()\` heavily: in the \`cpu\` workload every CPU looks for work at every tick. Lottery still follows the tickets (Figure ${lastF()}, right). With six children holding tickets in the ratio 1:2:…:6 its per-run share error is ${f1(M3.LOTTERY.lottery_error.mean)} points — lower than on one CPU, since three CPUs make three draws per tick — but the extremes are compressed: the child with 1/21 of the tickets receives ${f1(M3.LOTTERY.lottery_shares[0])}% instead of 4.8%, and the one with 6/21 receives ${f1(M3.LOTTERY.lottery_shares[5])}% instead of 28.6%. A process can occupy at most one CPU, a third of the machine, and while the heavily ticketed children are already running on the other CPUs, the remaining draws can only go to the lightly ticketed ones; proportional share keeps its meaning only when the processes clearly outnumber the CPUs.`));
const others3 = ["RR", "PRIORITY", "LOTTERY"].map((p) => M3[p].cpu_jain.mean);
add(P(`MLFQ keeps its advantage for interactive work (wakeup latency ${f1(M3.MLFQ.mix_wake.mean)} ms against ${f1(M3.RR.mix_wake.mean)} ms for RR in \`mix\` with nine processes). Among CPU-bound processes RR, priority and lottery share the three CPUs evenly (Jain index ${f3(minOf(others3))} or better), but MLFQ less so (${pm(M3.MLFQ.cpu_jain, f3)}). We did not investigate this further; the likely cause is that processes at different levels receive slices of different lengths, so over a short run the split depends on which level each process happened to be at when a CPU looked for work.`));

add(H2("5.8 The cost of a scheduling decision"));
add(figure(FIG("fig_overhead.png"), 6.3, "Mean time spent choosing the next process, measured with the time counter around `pickproc()` (E8); error bars: one standard deviation over 5 runs."));
add(P(`Figure ${lastF()} shows the average time of one decision. RR is cheapest because it stops at the first RUNNABLE process after the last one it ran; with ${nmax} processes it needs ${f1(ov.RR[nmax].us.mean)} µs. Priority and MLFQ always scan all 64 slots to find the best candidate (${f1(ov.PRIORITY[nmax].us.mean)} and ${f1(ov.MLFQ[nmax].us.mean)} µs), and lottery scans them twice and draws a random number (${f1(ov.LOTTERY[nmax].us.mean)} µs). The averages include *idle* decisions — scans that find nothing RUNNABLE, for example while children are blocked on the disk at the end of a run — which make up ${f0(minOf(idleAll))}–${f0(maxOf(idleAll))}% of all decisions and always cover the whole table. Their share falls as more processes are added, which is why the average falls with the number of processes, most of all for RR, whose busy decisions are the cheapest.`));
const ovAll = POL.flatMap((p) => ovN.map((n) => ov[p][n].us.mean));
add(P(`A decision spans roughly ${f0(minOf(ovAll) * 10)}–${f0(maxOf(ovAll) * 10)} counts of the time counter, so its 0.1 µs resolution is ample. The caveat is that under QEMU the counter follows the host's clock, so these numbers measure QEMU's emulation of the scan — dominated by the 64 lock acquisitions, which are expensive atomic operations under TCG — rather than what a RISC-V core would take. Even so they are small next to a 0.1 s tick: at one decision per tick, lottery spends about ${f2(ov.LOTTERY[nmax].us.mean / 1000)} ms in every 100 ms, ${f2(ov.LOTTERY[nmax].us.mean / 1000)}% of the CPU. On three CPUs the cost rises to ${f1(minOf(smpUs))}–${f1(maxOf(smpUs))} µs, because CPUs scanning the table at the same time contend for the same locks. A run queue per priority or per MLFQ level would make the choice constant-time and avoid most of the lock traffic; it is what production kernels do.`));

// 6. Discussion
add(H1("6. Discussion"));
add(P("**What we learned.**", { after: 40 }));
add(bullets([
  "The policy is the easy part. Most of the effort went into the rules that keep the policy correct on several CPUs — one lock at a time, re-checking the winner, and lock ordering against `tickslock` and `wait_lock` — and into measurement.",
  "Measurement changes what can be concluded, and what can be cheated. With tick-based numbers alone the I/O-bound processes appeared to use no CPU; the same blind spot let a gaming process monopolize MLFQ, and precise accounting fixed both.",
  "Textbook MLFQ needs additions to work as advertised: preemption at the tick boundary for interactive latency, and CPU-time accounting per level against gaming — and the second only came for free once it respected the tick boundaries at which a process can actually be stopped.",
  "Each policy trades one property for another: lottery trades short-term predictability for simple proportional share; priority trades fairness for control and needs aging to avoid starvation; MLFQ trades a little fairness among CPU-bound processes for much better responsiveness, and depends on its boost period.",
]));
add(P(`**Threats to validity.** All results come from QEMU's TCG emulator on one host, where the time counter follows the host clock and atomic operations are expensive, so absolute times — especially the cost of a decision — would differ on real RISC-V hardware; the comparisons between policies are what we rely on. Background activity on the host adds noise, which is why every configuration is a fresh boot, key comparisons are repeated five to ten times, and every figure shows the spread. The calibration of one unit of work (\`SPIN\` in \`schedtest\`) is specific to this host. Our workloads are synthetic; a real interactive program's bursts are less regular than \`pause(1)\`.`));
add(P(`**Limitations.** The scans are O(NPROC); \`getprocinfo()\` reports only live processes, so children measure themselves just before exiting; the policy is fixed at build time rather than switchable at run time; lottery draws a fresh ticket at every decision, which is exactly why its short-run shares vary; and the MLFQ allotment equals the quantum, where OSTEP suggests allotments of several quanta, which we did not explore; and aging raises a process one level per threshold, so the lowest priorities wait p × AGINGTICKS ticks before they can compete.`));

// 7. Changes since the proposal
add(H1("7. Changes Since the Proposal"));
add(P(`We completed everything planned in the proposal, including the stretch goals (MLFQ tuning, a 10 ms tick, three CPUs). Table ${nextT()} lists where the final work differs from the plan and why.`));
add(table(["Proposal", "Final report", "Reason"], [
  ["Three system calls", "Four: `getschedstat()` added", "Needed to measure the cost of a scheduling decision and to record the policy, its parameters and the random seed."],
  ["Accounting in ticks", "Ticks and the 0.1 µs time counter", "A 0.1 s tick cannot resolve interactive bursts (Section 5.4)."],
  ["MLFQ as in [4]", "Preemption at the tick boundary; demotion by CPU time per level", "Without the first, MLFQ's wakeup latency was worse than RR's; without the second, MLFQ could be gamed (Section 5.6)."],
  ["Boost period to be tuned", "Default boost 20 ticks (was 40)", "The best period in the tuning experiment (Section 5.5); all experiments use it."],
  ["Response time = first run − creation", "Also wakeup latency after every sleep", "First-run response is decided mostly by fork order; wakeup latency is what an interactive user sees."],
  ["Share measured on fixed work", "Share workloads run to a common deadline; a `fair` workload for Jain's index", "With fixed work every process ends with the same CPU time whatever the policy."],
], [0.25, 0.33, 0.42], "Differences between the proposal and the final work."));
add(P(`**Response to feedback.** [Add the changes suggested at the proposal talk (Sep 29), in the progress report (Oct 20) and at the presentation (Nov 10), and how each was addressed.]`));

// 8. Demonstration plan
add(H1("8. Demonstration Plan"));
add(P(`The 25-minute presentation on November 10 includes a live demonstration on a laptop running QEMU with one CPU. Each step builds a kernel with \`make qemu CPUS=1 SCHEDULER=...\` and runs \`schedtest\`, whose report prints the per-process table and the summary metrics. While a workload runs in the background we press Ctrl-P, which prints the process table with the scheduling fields straight from the console interrupt. (\`ps\` is no use here, and that is worth showing: on one CPU the shell and \`ps\` have to win the CPU from the workload like any other process — under lottery, with 10 of 110 tickets.) Every workload below has already been run on the final kernel as part of the evaluation.`));
add(bullets([
  "**Lottery (5 min).** `schedtest lottery 4 100 &`, then Ctrl-P every few seconds: the RUN column of the four children grows roughly in the ratio 1:2:3:4 of their tickets, and the final report shows the shares against the ticket ratio.",
  "**Starvation and aging (4 min).** `schedtest prio 4 60` on a kernel built with `AGINGTICKS=0` — three children never run — and again with aging after 5 ticks.",
  "**Interactive response (5 min).** The same `schedtest mix 6 4` on RR and on MLFQ, side by side in two terminals: the I/O-bound children's wakeup latency is several times lower under MLFQ. `schedtest trace 3 3` shows how the CPU-bound children interleave.",
  "**Gaming MLFQ (4 min).** `schedtest game 6 60` on MLFQ with `MLFQSTRICT=0` and with the default rule: the CPU-bound children's share, and Ctrl-P showing the gamers in the top level with almost no ticks of running time under the old rule.",
  "**Fallback.** If the live demonstration fails, we show the recorded console output in `results/raw/` and the figures of this report.",
]));

// 9. Conclusion
add(H1("9. Conclusion and Future Work"));
add(P(`We extended xv6's round-robin scheduler with priority scheduling with aging, lottery scheduling and MLFQ, made them correct on several CPUs, built the accounting and tools the kernel lacked, and measured all four policies. The measurements confirm what we expected in the proposal — lottery tracks ticket ratios over long runs, MLFQ gives interactive processes by far the best response, and priority scheduling without aging starves low-priority work — and add what a paper treatment leaves out: how long lottery takes to converge, the boost period at which MLFQ works best, how tick-based accounting misleads, how MLFQ can be gamed and fixed, and what scheduling costs. Natural next steps are stride scheduling or virtual-time accounting to remove lottery's short-run variance, per-level run queues to remove the O(NPROC) scans, per-CPU queues with load balancing, and switching policies at run time through a system call.`));

// Team roles
add(H1("Team Roles"));
add(table(["Member", "Role", "Contributions"], [
  ["[Member 1 Name, Student ID]", "Kernel", "Scheduling policies in `scheduler()` (`pickproc()`, `runproc()`), tick handling in `trap.c` and `sched_tick_*()`, locking and multi-core correctness, MLFQ tick-boundary preemption and the per-level CPU-time rule, the pseudo-random generator, `usertests` validation."],
  ["[Member 2 Name, Student ID]", "Interfaces and evaluation", "System calls and `struct procinfo` / `schedstat`, `ps`, `schedtest` and its workloads (including the gaming workload), the time-counter accounting fields, the QEMU harness (`runexp.py`), data analysis and figures (`analyze.py`)."],
  ["Both", "", "Design decisions, testing, the proposal and progress report, slides and demonstration, and this report."],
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
