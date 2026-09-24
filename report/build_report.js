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
const {
  P, H1, H2, bullets, numbered, code, table, figure, figurePair,
  BODY_FONT, HEAD_FONT, BODY_SIZE,
} = require("./docx_helpers");

const HERE = __dirname;
const ROOT = path.join(HERE, "..");
const FIG = (f) => path.join(HERE, "figures", f);
const N = JSON.parse(fs.readFileSync(FIG("numbers.json"), "utf8"));
const lines = (f) => fs.readFileSync(path.join(ROOT, "results", f), "utf8").trim().split("\n").length - 1;
const NPROCS = lines("procs.csv");
const NRUNS = lines("runs.csv");
// The last commit that changed what runs inside xv6 (not the tools or report).
const COMMIT = execSync("git log -1 --format=%h -- kernel user Makefile", { cwd: ROOT }).toString().trim();
// Lines added since the upstream tag, for Section 3.
const added = (paths) => execSync(`git diff --numstat xv6-riscv-rev5 HEAD -- ${paths}`, { cwd: ROOT })
  .toString().trim().split("\n").filter(Boolean)
  .reduce((s, l) => s + (parseInt(l.split("\t")[0], 10) || 0), 0);
const KLINES = added("kernel");
const ULINES = added("user");

const f0 = (x) => Math.round(x).toLocaleString("en-US");
const f1 = (x) => Number(x).toFixed(1);
const f2 = (x) => Number(x).toFixed(2);
const POL = ["RR", "PRIORITY", "LOTTERY", "MLFQ"];
const B = N.baseline, W = N.wake, S = N.share, Q = N.quanta, BO = N.boost;
const tick = "0.1 s tick", tick10 = "10 ms tick";

// Best boost period by mean phase-2 wakeup latency.
const boosts = Object.keys(BO).map(Number).sort((a, b) => a - b);
const bestBoost = boosts.filter((b) => b > 0).reduce((a, b) => (BO[b].wake_ms < BO[a].wake_ms ? b : a));
const turnGain = (1 - B.MLFQ.mix.turnaround_ms / B.RR.mix.turnaround_ms) * 100;
const conv = N.converge;
const convKeys = Object.keys(conv).map(Number).sort((a, b) => a - b);
const ov = N.overhead;
const ovN = Object.keys(ov.RR).map(Number).sort((a, b) => a - b);

// ------------------------------------------------------------------ content
const body = [];
const add = (...xs) => xs.forEach((x) => (Array.isArray(x) ? body.push(...x) : body.push(x)));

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
  alignment: AlignmentType.CENTER, spacing: { after: 200 },
  border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 8 } },
}));

// Abstract.
add(new Paragraph({ children: [new TextRun({ text: "Abstract", bold: true, font: HEAD_FONT, size: 22 })], spacing: { after: 60 } }));
add(P(`xv6, MIT's teaching operating system, schedules processes round-robin with a one-tick quantum and keeps no record of how processes use the CPU. We added three policies to the RISC-V version of xv6 — priority scheduling with aging, lottery scheduling, and a three-level feedback queue (MLFQ) with a periodic boost — selectable at build time next to the original round-robin (RR). We also added per-process accounting at two resolutions (clock ticks, and the 0.1 µs RISC-V time counter), four system calls, a \`ps\` command, a workload generator, and an automated harness that boots xv6 under QEMU and collects the measurements. Over ${NRUNS} measured runs (${f0(NPROCS)} process records, 40 kernel configurations) we find that lottery scheduling delivers CPU shares of ${S.LOTTERY.shares.map(f1).join(" / ")}% for tickets in the ratio 1:2:3:4; that priority scheduling without aging starves every lower-priority process; that MLFQ cuts the wakeup latency of interactive processes from ${f0(W.RR[tick].mean)} ms under RR to ${f0(W.MLFQ[tick].mean)} ms; and that the MLFQ boost period has a clear optimum near ${bestBoost} ticks. All four kernels pass xv6's \`usertests\` on three CPUs.`));

// 1. Introduction
add(H1("1. Introduction"));
add(P(`Every CPU in xv6 runs \`scheduler()\` in \`kernel/proc.c\`, which walks the 64-entry process table and runs each RUNNABLE process in turn. A timer interrupt about every 0.1 s (1,000,000 cycles of the time counter) makes the trap handlers call \`yield()\`. The result is round-robin with a one-tick quantum: every process is treated the same, there is no way to express importance or CPU share, interactive and CPU-bound processes are not told apart, and the kernel does not record how much CPU time a process has used.`));
add(P(`In class we studied priority, proportional-share and multi-level feedback queue scheduling on paper. This project builds them inside a real kernel, where timer interrupts, per-process locks and several CPUs have to be handled correctly, and then measures how each policy actually behaves. The work goes beyond the course material in three ways: the policies run in a multiprocessor kernel rather than a simulator; we had to build the measurement infrastructure the kernel lacked; and the evaluation covers questions a textbook treatment leaves open, such as how quickly lottery scheduling converges, what the MLFQ boost period should be, and what the scheduler itself costs.`));
add(P("**Contributions.**", { after: 40 }));
add(bullets([
  "Three new policies — priority with aging, lottery, and MLFQ with boost — sharing one dispatch path that is safe on several CPUs, selected with `make qemu SCHEDULER=...` (Section 3).",
  "Per-process accounting at tick and at time-counter resolution, including the wakeup latency of each process, and four system calls (`setpriority`, `settickets`, `getprocinfo`, `getschedstat`) with a `ps` command.",
  "`schedtest`, a workload suite with seven workloads, and a harness (`tools/runexp.py`, `tools/analyze.py`) that runs the whole evaluation unattended and produces every figure in this report.",
  `An evaluation of the four policies over ${NRUNS} runs: response, turnaround, CPU share, fairness, starvation, MLFQ tuning, a finer tick, three CPUs, and the cost of a scheduling decision (Sections 4–5).`,
]));

// 2. Background
add(H1("2. Background"));
add(H2("2.1 Scheduling in xv6"));
add(P(`We work on the official \`mit-pdos/xv6-riscv\` repository at tag \`xv6-riscv-rev5\` [2], which matches revision 5 of the xv6 book [1]; later commits changed internal kernel interfaces, and fixing the version keeps our code consistent with the book. Each process has a \`struct proc\` protected by its own spin lock \`p->lock\`. The scheduler takes \`p->lock\`, marks the process RUNNING and calls \`swtch()\`; the process gives the CPU back through \`sched()\` from \`yield()\`, \`sleep()\` or \`exit()\`, still holding its lock, which the scheduler then releases. Only CPU 0 advances the global \`ticks\` counter in \`clockintr()\`, but every CPU receives its own timer interrupt, and \`usertrap()\` and \`kerneltrap()\` call \`yield()\` on each one. Acquiring a spin lock disables interrupts on that CPU, so a timer interrupt never arrives while the CPU holds a lock — a property our tick handling relies on.`));
add(H2("2.2 The three policies"));
add(P(`**Priority scheduling** always runs the most important RUNNABLE process; it is simple and predictable but starves low-priority work unless waiting processes are gradually promoted (*aging*). **Lottery scheduling** [3] gives each process tickets and draws a winning ticket at every decision, so each process receives CPU time in proportion to its tickets on average — probabilistically fair, but only over many draws. **MLFQ** [4] infers what a process is from how it behaves: a process that uses its whole time slice is treated as CPU-bound and moves down to a lower-priority queue with a longer slice, one that blocks early stays up, and a periodic *boost* returns every process to the top so that nothing starves and processes whose behaviour changes are re-classified.`));

// 3. Design and implementation
add(H1("3. Design and Implementation"));
add(P(`Figure 1 shows the path from a timer interrupt through the scheduler, and Table 1 lists the files we changed. In all, ${f0(KLINES)} lines were added to the kernel and ${f0(ULINES)} to user space; the policy is fixed at build time by a \`-DSCHEDULER\` flag, so each kernel contains exactly one policy and no run-time dispatch.`));
add(figure(FIG("fig_design.png"), 6.3, "How a timer tick reaches the scheduler. Every policy shares this path; only `pickproc()` and the quantum differ."));
add(table(["File", "Change"], [
  ["`kernel/sched.h` (new)", "Policy ids, tunable parameters, and `struct procinfo` / `struct schedstat`, shared with user space."],
  ["`kernel/proc.h`, `proc.c`", "Scheduling and accounting fields; `pickproc()` / `runproc()` and the new `scheduler()`; tick handling; the new system calls' kernel side; extra columns in the Ctrl-P listing."],
  ["`kernel/trap.c`", "`clockintr()` calls `sched_tick_all()`; the trap handlers yield only when `sched_tick_proc()` reports an expired quantum; tick length from `TICK_CYCLES`."],
  ["`kernel/rand.c` (new)", "xorshift64* pseudo-random generator; the kernel had none and lottery scheduling needs one."],
  ["`kernel/syscall.[ch]`, `sysproc.c`, `user/usys.pl`, `user/user.h`", "System calls `setpriority`, `settickets`, `getprocinfo`, `getschedstat`."],
  ["`user/ps.c`, `user/schedtest.c` (new)", "Process listing; workload generator and per-run report."],
  ["`Makefile`", "`SCHEDULER`, `TICKCYCLES`, `BOOSTTICKS`, `AGINGTICKS`, `MLFQQUANTA`; the kernel rebuilds when any of them changes."],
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
add(P(`The comparison may read a stale field of the previous best candidate, which can cost one sub-optimal choice but can never run a process twice. The same rule shaped the rest of the design: \`clockintr()\` calls \`sched_tick_all()\` only after releasing \`tickslock\`, because \`wakeup()\` already takes \`tickslock\` before \`p->lock\`; the MLFQ check for waiting higher-priority work (below) releases the running process's lock before scanning; and \`getprocinfo()\` takes \`wait_lock\` before any \`p->lock\`, as \`wait()\` does. Ties between equally ranked processes are broken by a dispatch stamp incremented with an atomic instruction, so that equals are served round-robin rather than in table order.`));

add(H2("3.2 Ticks and quanta"));
add(P(`xv6 yields on every timer interrupt. We split that into two functions. \`sched_tick_proc()\` runs on the CPU that took the interrupt, charges the tick to the running process, and returns whether its quantum has expired; the trap handler yields only then. \`sched_tick_all()\` runs once per tick on CPU 0 and charges waiting and sleeping time to every other process, ages priorities, and performs the MLFQ boost. The quantum is one tick for RR, priority and lottery — their behaviour is unchanged — and \`MLFQQUANTA\` ticks per level for MLFQ.`));

add(H2("3.3 The policies"));
add(P(`**Priority with aging.** Priorities run from 0 (highest) to 20, default 10, inherited on \`fork()\` and set with \`setpriority()\`. The scheduler runs the RUNNABLE process with the smallest *effective* priority. A process that has been RUNNABLE for \`AGINGTICKS\` ticks without running moves up one level; its effective priority drops back to its base as soon as it is dispatched, so aging is a way out of starvation, not a permanent promotion. \`AGINGTICKS=0\` disables aging.`));
add(P(`**Lottery.** Tickets default to 10, are inherited on \`fork()\`, and are set with \`settickets()\`. One pass over the table adds up the tickets of RUNNABLE processes; \`randn()\` draws a number below that total with no lock held; a second pass walks the running sum to the winner. Processes can change state between the passes, so the last RUNNABLE process seen is the fallback, and the winner is re-checked under its lock as usual.`));
add(P(`**MLFQ.** Three queues with quanta of 1, 2 and 4 ticks by default. New processes start in the top queue; a process that uses its whole quantum drops one level; one that blocks first keeps its level; every \`BOOSTTICKS\` ticks every process returns to the top. We made one addition to the design in our proposal: when the running process is below the top queue and some process is waiting in a higher queue, \`sched_tick_proc()\` makes it yield at the next tick instead of finishing a quantum of up to four ticks. Without this, an interactive process that wakes up in the top queue can wait longer than it would under plain RR, which defeats the purpose of MLFQ.`));

add(H2("3.4 Accounting and system calls"));
add(P(`Each process records its creation, first-dispatch and exit ticks and the ticks it spent running, waiting and sleeping, as planned. Early measurements showed that a 0.1 s tick is far too coarse for interactive processes, whose CPU bursts last a few milliseconds (Section 5.4), so we also account in cycles of the RISC-V time counter (10 MHz under QEMU). Every place that makes a process RUNNABLE goes through \`make_runnable()\`, which stamps the time and notes whether the process is coming out of \`sleep()\`; \`runproc()\` adds the time since that stamp to the process's waiting time and, after a wakeup, to its *wakeup latency*, and adds the time until the process gives the CPU back to its running time. Table 2 lists the system calls.`));
add(table(["System call", "Purpose"], [
  ["`int setpriority(int pid, int prio)`", "Set the base priority (0–20) of a process, `pid` 0 meaning the caller; returns the old value."],
  ["`int settickets(int pid, int n)`", "Set the lottery tickets of a process; returns the old value."],
  ["`int getprocinfo(struct procinfo *buf, int nmax)`", "Copy scheduling state and accounting of every live process; returns the count. Used by `ps` and `schedtest`."],
  ["`int getschedstat(struct schedstat *st)`", "Policy, parameters, the number of scheduling decisions, the cycles they took, and context switches. Added for the overhead measurement."],
], [0.42, 0.58], "System calls added."));

add(H2("3.5 Workloads and harness"));
add(P(`\`schedtest\` forks children of three kinds: *CPU-bound* ones spin in a tight loop; *I/O-bound* ones compute for about 5 ms and then \`pause(1)\`, imitating an interactive program waiting for input; *phased* ones are CPU-bound for a while and then turn I/O-bound. Fixed-work workloads (\`cpu\`, \`io\`, \`mix\`) measure turnaround, response and waiting time. Share workloads (\`lottery\`, \`prio\`) run every child until the same deadline, so the CPU each child gets is decided by the policy rather than by how much work it was given. Each child reads its own accounting with \`getprocinfo()\` just before exiting and leaves it in a file for the parent. \`tools/runexp.py\` builds each kernel configuration, boots it under QEMU, types the commands at the shell, waits for the prompt, and collects the machine-readable lines \`schedtest -c\` prints; \`tools/analyze.py\` turns them into the figures below.`));
add(P(`**Testing.** Besides the experiments, each of the four kernels passes xv6's full \`usertests\` suite on three CPUs. The harness also caught a bug in our own tool: the first version sent the children's reports through one pipe, and because xv6's \`pipewrite()\` is not atomic once the 512-byte buffer is full, reports from 16 children finishing together interleaved and crashed the parent. We moved to one file per child and re-ran every experiment.`));

// 4. Methodology
add(H1("4. Evaluation Methodology"));
add(P(`**Platform.** QEMU 8.2.2 (TCG) emulating the \`virt\` machine with 128 MB, under WSL 2 (Ubuntu 24.04) on an AMD Ryzen 9 9900X; \`riscv64-linux-gnu-gcc\` 13.3; kernel commit \`${COMMIT}\`. Unless stated otherwise xv6 runs on **one CPU** with the default 0.1 s tick, MLFQ quanta 1/2/4 ticks with a boost every 40 ticks, and aging after 5 ticks. One unit of \`schedtest\` work is about one tick of CPU time on this host.`));
add(P(`**Metrics.** *Turnaround* is exit minus creation; *response* is first dispatch minus creation; *waiting* is time RUNNABLE but not running; *wakeup latency* is the delay between a sleeping process being woken and running, averaged over all wakeups of the I/O-bound processes in a run; *CPU share* is a process's running time over the total. We report Jain's fairness index J = (Σx)² / (n·Σx²) [5] over the CPU-bound processes, and for proportional share the mean absolute difference between each child's share and its ticket ratio (*share error*). The cost of a decision is the time spent in \`pickproc()\`. All times come from the time counter; tick counts are used only where noted.`));
add(table(["Exp.", "Question", "Configurations", "Runs"], [
  ["E1", "Response, turnaround and waiting on fixed work", "4 policies × cpu 4×6, io 4×6, mix 6×4", "5 each"],
  ["E2", "CPU share vs. tickets; how fast lottery converges", "4 policies × lottery 4 children × 100 ticks; lottery at 10–200 ticks", "3–5"],
  ["E3", "Starvation and aging", "PRIORITY, aging off/2/5/10/20 ticks, priorities 0/6/13/20, 60 ticks", "3"],
  ["E4", "A 10 ms tick", "4 policies, TICKCYCLES = 100,000, boost and aging scaled ×10", "3–5"],
  ["E5", "MLFQ quanta", "1/1/1, 1/2/4, 2/4/8, 1/4/16, 4/4/4 × mix and phase", "3"],
  ["E6", "MLFQ boost period", "none, 5, 10, 20, 40, 80 ticks × phase 6×6", "3"],
  ["E7", "Three CPUs", "4 policies × cpu 6×6, mix 9×4, lottery 6 × 100 ticks", "2–3"],
  ["E8", "Cost of a scheduling decision", "4 policies × 2, 8, 16 CPU-bound processes", "2"],
], [0.07, 0.33, 0.48, 0.12], `Experiments. Each configuration is one boot of a freshly built kernel; ${NRUNS} runs in total.`));

// 5. Results
add(H1("5. Results"));
const lowShare = (p) => (p === "PRIORITY" ? N.aging["aging-5"] : N.aging[`aging-${p}`]).low_share_pct;
const ov8 = ovN.includes(8) ? 8 : ovN[Math.floor(ovN.length / 2)];
add(P(`Table ${require("./docx_helpers").nextTable()} summarizes the main result of each experiment per policy; the subsections that follow discuss them with the figures.`, { keepNext: true }));
add(table(["Policy", "mix turnaround (ms)", "I/O wakeup, 0.1 s tick (ms)", "I/O wakeup, 10 ms tick (ms)", "Share error, tickets 1:2:3:4 (pts)", "Lower-priority share, prio (%)", `Decision cost, ${ov8} procs (µs)`],
  POL.map((p) => [p, f0(B[p].mix.turnaround_ms), f1(W[p][tick].mean), f1(W[p][tick10].mean), f1(S[p].mae_pct), f1(lowShare(p)), f1(ov[p][ov8])]),
  [0.13, 0.13, 0.15, 0.15, 0.15, 0.15, 0.14],
  "Summary per policy, one CPU. Share error: mean |share − ticket ratio| over 100 ticks. Lower-priority share: CPU received by the three children with priorities 6, 13 and 20 in a 60-tick run (PRIORITY with aging after 5 ticks).",
  { numericFrom: 1 }));
add(H2("5.1 Response and turnaround"));
add(figure(FIG("fig_baseline.png"), 6.3, `Fixed-work workloads on one CPU (E1), mean of 5 runs: \`cpu\` has 4 CPU-bound children with 6 units of work each, \`io\` 4 I/O-bound children with 6 bursts, \`mix\` 3 of each with 4. Values are shown for the bars the text discusses; Table ${require("./docx_helpers").nextTable()} lists all of them.`));
add(table(["Policy", "cpu: turnaround", "cpu: response", "io: turnaround", "io: response", "mix: turnaround", "mix: response", "mix: waiting"],
  POL.map((p) => [p, f0(B[p].cpu.turnaround_ms), f0(B[p].cpu.response_ms), f0(B[p].io.turnaround_ms), f1(B[p].io.response_ms), f0(B[p].mix.turnaround_ms), f0(B[p].mix.response_ms), f0(B[p].mix.waiting_ms)]),
  [0.16, 0.12, 0.12, 0.12, 0.12, 0.12, 0.12, 0.12],
  "Averages of Figure 2 in milliseconds (E1, one CPU, 0.1 s tick, 5 runs each).", { numericFrom: 1 }));
add(P(`With only CPU-bound processes (Figure 2, left group), RR and priority have the *highest* average turnaround, ${f0(B.RR.cpu.turnaround_ms)} and ${f0(B.PRIORITY.cpu.turnaround_ms)} ms, against ${f0(B.LOTTERY.cpu.turnaround_ms)} ms for lottery and ${f0(B.MLFQ.cpu.turnaround_ms)} ms for MLFQ. This is the textbook result for jobs of equal length: slicing the CPU finely lets all four progress together, so all four finish near the end, whereas MLFQ's 4-tick quanta at the bottom level, and lottery's runs of consecutive wins, let some jobs finish early and pull the average down. (With equal priorities, priority scheduling degenerates into RR.) Lottery varies most from run to run (standard deviation ${f0(B.LOTTERY.cpu.turnaround_sd)} ms against ${f0(B.RR.cpu.turnaround_sd)} ms for RR) and has by far the worst response time, ${f0(B.LOTTERY.cpu.response_ms)} ms, because a newly created process may lose several draws before it first runs.`));
add(P(`The \`mix\` workload is where the policies separate. MLFQ lowers the average turnaround by ${f0(turnGain)}% compared with RR (${f0(B.MLFQ.mix.turnaround_ms)} ms against ${f0(B.RR.mix.turnaround_ms)} ms) and the average waiting time from ${f0(B.RR.mix.waiting_ms)} ms to ${f0(B.MLFQ.mix.waiting_ms)} ms. The CPU-bound processes sink to the lower queues, and the I/O-bound ones, which never use a whole quantum, stay at the top and are served as soon as they wake up; their wakeup latency falls from ${f0(N.mix_wake_ms.RR.mean)} ms under RR to ${f1(N.mix_wake_ms.MLFQ.mean)} ms (Section 5.4). Priority and lottery treat the two kinds of process alike and stay close to RR (${f0(B.PRIORITY.mix.turnaround_ms)} and ${f0(B.LOTTERY.mix.turnaround_ms)} ms).`));

add(H2("5.2 Proportional share"));
add(figure(FIG("fig_share.png"), 6.3, "CPU share of four CPU-bound children holding 10, 20, 30 and 40 tickets over 100 ticks (E2); black bars mark the ticket ratio. Error bars: standard deviation over 3 runs."));
add(P(`Only lottery scheduling responds to tickets (Figure 3): the four children receive ${S.LOTTERY.shares.map(f1).join(", ")}% of the CPU for ideal shares of 10, 20, 30 and 40%, a share error of ${f1(S.LOTTERY.mae_pct)} percentage points. The other policies ignore tickets and split the CPU evenly (share error ${f1(S.RR.mae_pct)} points for RR). MLFQ's split (${S.MLFQ.shares.map(f1).join(", ")}%) is coarser than RR's because all four children soon sit in the bottom queue, where the CPU is handed out in 4-tick quanta, so a 100-tick run is divided in larger pieces.`));
add(figurePair(FIG("fig_converge.png"), FIG("fig_aging.png"), `Left: lottery share error against run length, mean and standard deviation over 3–5 runs (E2); the gray line falls as 1/√n. Right: CPU share of the three lower-priority children under PRIORITY in a 60-tick run, as the aging threshold varies (E3).`));
add(P(`Lottery is fair only on average, and Figure 4 (left) shows how long the average takes. The share error falls from ${f1(conv[convKeys[0]].mae_pct)} points over ${convKeys[0]} ticks to ${f1(conv[convKeys[convKeys.length - 1]].mae_pct)} points over ${convKeys[convKeys.length - 1]} ticks — roughly as 1/√n in the number of draws, as the binomial model predicts. With one draw per 0.1 s tick, a process's share over a couple of seconds can be far from its ticket ratio; a deterministic proportional-share scheme such as stride scheduling [6] would remove this variance.`));

add(H2("5.3 Starvation and aging"));
add(P(`With aging disabled, the three lower-priority children in the \`prio\` workload receive **${f1(N.aging["aging-0"].low_share_pct)}%** of the CPU: the priority-0 child runs for the whole 60 ticks and the others never run at all (Figure 4, right). This is the starvation we expected. With aging after 2 ticks they receive ${f1(N.aging["aging-2"].low_share_pct)}%, and after 5 ticks ${f1(N.aging["aging-5"].low_share_pct)}%. With thresholds of 10 and 20 ticks they again receive ${f1(N.aging["aging-10"].low_share_pct)}% within 60 ticks: aging raises a process one level per threshold, and the priority-6 child needs 6 × 10 = 60 ticks of waiting before it can compete with the priority-0 child. Because a boost is given up as soon as the process runs, the waiting processes get a turn now and then rather than an equal share; the high-priority process keeps most of the CPU, which is what aging is for. For comparison, RR, lottery and MLFQ ignore priorities and give the three children ${f1(N.aging["aging-RR"].low_share_pct)}%, ${f1(N.aging["aging-LOTTERY"].low_share_pct)}% and ${f1(N.aging["aging-MLFQ"].low_share_pct)}%.`));

add(H2("5.4 Interactive response and the length of a tick"));
add(figure(FIG("fig_wakeup.png"), 6.3, "Wakeup latency of the I/O-bound children in the mix workload with a 0.1 s tick (E1) and a 10 ms tick (E4)."));
const sm = N.sampling;
add(P(`Wakeup latency is the metric that matters for an interactive process. With a 0.1 s tick, an I/O-bound child that wakes up under RR waits ${f0(W.RR[tick].mean)} ms on average before it runs — about one whole tick of another process's time slice. Priority and lottery are similar (${f0(W.PRIORITY[tick].mean)} and ${f0(W.LOTTERY[tick].mean)} ms). MLFQ serves it in ${f1(W.MLFQ[tick].mean)} ms, ${f0(W.RR[tick].mean / W.MLFQ[tick].mean)} times faster, because of the tick-boundary preemption of Section 3.3. MLFQ's figure varies between runs (standard deviation ${f1(W.MLFQ[tick].sd)} ms) for a reason we could pin down: in the ${N.mlfq_mix_boost.runs_without} runs during which no boost occurred the latency was ${f1(N.mlfq_mix_boost.without_ms)} ms, and in the ${N.mlfq_mix_boost.runs_with_boost === 1 ? "one run" : N.mlfq_mix_boost.runs_with_boost + " runs"} that spanned a boost tick it was ${f1(N.mlfq_mix_boost.with_boost_ms)} ms, because the boost lifts the CPU-bound children back into the top queue, where they compete with the interactive ones until they sink again. With a 10 ms tick (Figure 5, right) every policy improves, since no process holds the CPU for longer than one short tick without being checked: RR drops to ${f1(W.RR[tick10].mean)} ms and MLFQ to ${f1(W.MLFQ[tick10].mean)} ms.`));
add(P(`The finer tick also shows how misleading tick-based accounting is for short bursts. Averaged over the I/O-bound processes of E1, tick sampling charges each of them ${f1(sm[tick].tick_run_ms)} ms of running time while the time counter measures ${f1(sm[tick].counter_run_ms)} ms, and reports ${f0(sm[tick].tick_wait_ms)} ms of waiting against ${f0(sm[tick].counter_wait_ms)} ms measured. The sleeping time it reports is ${f0(sm[tick].tick_sleep_ms)} ms: \`pause(1)\` returns at the next tick, and \`wakeup()\` runs before the per-tick accounting, so a process that sleeps for less than a tick is always seen as RUNNABLE. With a 10 ms tick the running time is close (${f1(sm[tick10].tick_run_ms)} against ${f1(sm[tick10].counter_run_ms)} ms), but the waiting time is still overstated. Fine-grained accounting was therefore necessary for every interactive metric in this report.`));

add(H2("5.5 Tuning MLFQ"));
add(figure(FIG("fig_boost.png"), 6.3, `MLFQ boost period (E6), phase workload: three CPU-bound children and three that compute and then turn interactive. Left: wakeup latency of the interactive phase, mean and standard deviation over 3 runs. Right: share of the CPU taken by the CPU-bound children.`));
add(P(`The \`phase\` workload tests the second purpose of the boost. The phased children use their full quantum at first and sink to the bottom queue; when they turn interactive, only a boost can bring them back up. Without a boost they stay at the bottom for good and wait ${f0(BO[0].wake_ms)} ms per wakeup on average, with a worst case of ${f1(BO[0].max_ms / 1000)} s (Figure 6). A boost every ${bestBoost} ticks brings the average down to ${f0(BO[bestBoost].wake_ms)} ms. Boosting too often hurts again — every ${boosts[1]} ticks gives ${f0(BO[boosts[1]].wake_ms)} ms — because the CPU-bound children are lifted back to the top as well, where they compete with the interactive ones on equal terms. A period of 80 ticks is longer than the interactive phase and is no better than no boost at all (${f0(BO[80].wake_ms)} ms). The share taken by the CPU-bound children barely moves (${f1(Math.min(...boosts.map((b) => BO[b].cpu_share_pct)))}–${f1(Math.max(...boosts.map((b) => BO[b].cpu_share_pct)))}%), so the boost buys responsiveness almost for free in this workload.`));
add(figure(FIG("fig_quanta.png"), 6.3, "MLFQ quanta (E5), boost every 40 ticks, 3 runs each. Left: wakeup latency in the interactive phase of the phase workload. Middle and right: wakeup latency of the I/O-bound children and turnaround of the CPU-bound children in the mix workload."));
add(P(`Figure 7 varies the quanta. The I/O-bound processes stay in the top queue, so their latency is governed by the top-level quantum: with a 1-tick top quantum they wait ${f0(Q["1-2-4"].mix_wake_ms)}–${f0(Q["1-1-1"].mix_wake_ms)} ms, with 2/4/8 ${f0(Q["2-4-8"].mix_wake_ms)} ms and with a flat 4/4/4 ${f0(Q["4-4-4"].mix_wake_ms)} ms. The CPU-bound processes pull the other way: 4/4/4 gives them the best turnaround (${f0(Q["4-4-4"].cpu_turn_ms)} ms against ${f0(Q["1-2-4"].cpu_turn_ms)} ms for 1/2/4 and ${f0(Q["1-1-1"].cpu_turn_ms)} ms for 1/1/1), for the same reason RR has the worst turnaround in Section 5.1. Quanta that grow with the level get most of both: the top level stays responsive, and CPU-bound processes, which sink quickly, get long slices. This is the usual MLFQ advice, and our measurements support it. On the phase workload, 1/2/4 and 1/4/16 are equally good (${f0(Q["1-2-4"].phase_wake_ms)} and ${f0(Q["1-4-16"].phase_wake_ms)} ms), so the default is a sound choice.`));

add(H2("5.6 Three CPUs"));
const M3 = N.smp3;
add(figure(FIG("fig_smp_lottery.png"), 6.3, "Lottery shares on one CPU (4 children) and on three CPUs (6 children), E2 and E7; black bars mark the ticket ratio."));
add(P(`All four policies ran every workload on three CPUs without errors, which exercises the re-check in \`pickproc()\` heavily: in the \`cpu\` workload every CPU looks for work at every tick. Lottery still follows the tickets (Figure 8, right). With six children holding tickets in the ratio 1:2:…:6 its share error is ${f1(M3.LOTTERY.lottery_mae_pct)} points — lower than on one CPU, since three CPUs make three draws per tick — but the extremes are compressed: the child with 1/21 of the tickets receives ${f1(M3.LOTTERY.lottery_shares[0])}% instead of 4.8%, and the one with 6/21 receives ${f1(M3.LOTTERY.lottery_shares[5])}% instead of 28.6%. A process can occupy at most one CPU, a third of the machine, and while the heavily ticketed children are already running on the other CPUs, the remaining draws can only go to the lightly ticketed ones. Proportional share keeps its intended meaning only when the processes clearly outnumber the CPUs. MLFQ keeps its advantage for interactive work (wakeup latency ${f1(M3.MLFQ.mix_wake_ms)} ms against ${f1(M3.RR.mix_wake_ms)} ms for RR in \`mix\` with nine processes), and all four policies share the CPU evenly among CPU-bound processes (Jain index ${f2(Math.min(...POL.map((p) => M3[p].cpu_jain)))} or better).`));

add(H2("5.7 The cost of a scheduling decision"));
add(figure(FIG("fig_overhead.png"), 6.3, "Mean time spent choosing the next process, measured with the time counter around `pickproc()` (E8)."));
const nmax = ovN[ovN.length - 1];
const idle = N.overhead_idle_pct;
const idleAll = POL.flatMap((p) => ovN.map((n) => idle[p][n]));
add(P(`Figure 9 shows the average time of one decision. RR is cheapest because it stops at the first RUNNABLE process after the last one it ran; with ${nmax} processes it needs ${f1(ov.RR[nmax])} µs. Priority and MLFQ always scan all 64 slots to find the best candidate (${f1(ov.PRIORITY[nmax])} and ${f1(ov.MLFQ[nmax])} µs), and lottery scans them twice and draws a random number (${f1(ov.LOTTERY[nmax])} µs). The averages include *idle* decisions — scans that find nothing RUNNABLE, for example while children are blocked on the disk at the end of a run — which make up ${f0(Math.min(...idleAll))}–${f0(Math.max(...idleAll))}% of all decisions and always cover the whole table. Their share falls as more processes are added, which is why the average falls with the number of processes, most of all for RR, whose busy decisions are the cheapest.`));
add(P(`These times are dominated by the 64 lock acquisitions per scan, which are expensive atomic operations under QEMU's TCG, so they overstate what real hardware would pay. They are nevertheless small next to a 0.1 s tick: at one decision per tick, even lottery spends about ${f2(ov.LOTTERY[nmax] / 1000)} ms in every 100 ms, i.e. ${f2(ov.LOTTERY[nmax] / 1000)}% of the CPU. On three CPUs the cost rises to ${f1(Math.min(...POL.map((p) => N.overhead_smp3[p])))}–${f1(Math.max(...POL.map((p) => N.overhead_smp3[p])))} µs, because CPUs scanning the table at the same time contend for the same locks. A run queue per priority or per MLFQ level would make the choice constant-time and avoid most of the lock traffic; it is what production kernels do.`));

// 6. Discussion
add(H1("6. Discussion"));
add(P("**What we learned.**", { after: 40 }));
add(bullets([
  "The policy is the easy part. Most of the effort went into the rules that keep the policy correct on several CPUs — one lock at a time, re-checking the winner, and lock ordering against `tickslock` and `wait_lock` — and into measurement.",
  "Measurement changes what can be concluded. With tick-based numbers alone, the I/O-bound processes appeared to use no CPU and to spend their sleep waiting; the time counter was needed to see what the scheduler actually does.",
  "Textbook MLFQ needs an addition to work as advertised. Without preemption at the tick boundary, a woken interactive process could wait out a four-tick quantum, and MLFQ would have been worse than RR for exactly the workload it is designed for.",
  "Each policy trades one property for another: lottery trades short-term predictability for simple proportional share; priority trades fairness for control and needs aging to avoid starvation; MLFQ trades a little fairness among CPU-bound processes for much better responsiveness, and depends on its boost period.",
]));
add(P(`**Threats to validity.** All results come from QEMU's TCG emulator, where the time counter follows the host clock and atomic operations are expensive, so absolute times — especially the cost of a decision — would differ on real RISC-V hardware; the comparisons between policies are what we rely on. The time counter's resolution is 0.1 µs, too coarse to time a single short decision, so we report averages over hundreds of decisions. Background activity on the host adds noise, which is why every configuration is a fresh boot and every point is an average over several runs with its spread shown. Our workloads are synthetic; a real interactive program's bursts are less regular than \`pause(1)\`.`));
add(P(`**Limitations.** The scans are O(NPROC); \`getprocinfo()\` reports only live processes, so children measure themselves just before exiting; the policy is fixed at build time rather than switchable at run time; and lottery draws a fresh ticket at every decision, which is exactly why its short-run shares vary.`));

// 7. Changes since the proposal
add(H1("7. Changes Since the Proposal"));
add(P(`We completed everything planned in the proposal, including the stretch goals (MLFQ tuning, a 10 ms tick, three CPUs). Table ${require("./docx_helpers").nextTable()} lists where the final work differs from the plan and why.`));
add(table(["Proposal", "Final report", "Reason"], [
  ["Three system calls", "Four: `getschedstat()` added", "Needed to measure the cost of a scheduling decision and to report the policy and its parameters."],
  ["Accounting in ticks", "Ticks and the 0.1 µs time counter", "A 0.1 s tick cannot resolve interactive bursts (Section 5.4)."],
  ["MLFQ as in [4]", "Plus preemption at the tick boundary when a higher queue has work", "Without it, MLFQ's wakeup latency was worse than RR's."],
  ["Response time = first run − creation", "Also wakeup latency after every sleep", "First-run response is decided mostly by fork order; wakeup latency is what an interactive user sees."],
  ["Share measured on fixed work", "Share workloads run to a common deadline", "With fixed work every process ends with the same CPU time whatever the policy."],
  ["MLFQ quanta fixed at 1/2/4", "Configurable (`MLFQQUANTA`), plus a phase workload", "Needed for the tuning experiments of Section 5.5."],
], [0.25, 0.33, 0.42], "Differences between the proposal and the final work."));
add(P(`**Response to feedback.** [Add the changes suggested at the proposal talk (Sep 29), in the progress report (Oct 20) and at the presentation (Nov 10), and how each was addressed.]`));

// 8. Conclusion
add(H1("8. Conclusion and Future Work"));
add(P(`We extended xv6's round-robin scheduler with priority scheduling with aging, lottery scheduling and MLFQ, made them correct on several CPUs, built the accounting and tools the kernel lacked, and measured all four policies. The measurements confirm what we expected in the proposal — lottery tracks ticket ratios over long runs, MLFQ gives interactive processes by far the best response, and priority scheduling without aging starves low-priority work — and add what a paper treatment leaves out: how long lottery takes to converge, the boost period at which MLFQ works best, how tick-based accounting misleads, and what scheduling costs. Natural next steps are stride scheduling to remove lottery's short-run variance, per-level run queues to remove the O(NPROC) scans, per-CPU queues with load balancing, and switching policies at run time through a system call.`));

// Team roles
add(H1("Team Roles"));
add(table(["Member", "Role", "Contributions"], [
  ["[Member 1 Name, Student ID]", "Kernel", "Scheduling policies in `scheduler()` (`pickproc()`, `runproc()`), tick accounting and quantum logic in `trap.c` and `sched_tick_*()`, locking and multi-core correctness, MLFQ tick-boundary preemption, the pseudo-random generator, `usertests` validation."],
  ["[Member 2 Name, Student ID]", "Interfaces and evaluation", "System calls and `struct procinfo` / `schedstat`, `ps`, `schedtest` and its workloads, the time-counter accounting fields, the QEMU harness (`runexp.py`), data analysis and figures (`analyze.py`)."],
  ["Both", "", "Design decisions, testing, the proposal and progress report, slides and demo, and this report."],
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
