// Build the two-page progress report (report/Progress_Report_xv6_Scheduling.docx)
// due on October 20.
//
//   NODE_PATH=~/docxgen/node_modules node report/build_progress.js
//
// Like build_report.js, every measured number comes from
// report/figures/numbers.json.
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, AlignmentType, LevelFormat,
  Footer, PageNumber, BorderStyle,
} = require("docx");
const H = require("./docx_helpers");
const { P, H1, bullets, table, BODY_FONT, HEAD_FONT } = H;

const HERE = __dirname;
const N = JSON.parse(fs.readFileSync(path.join(HERE, "figures", "numbers.json"), "utf8"));

const rnd = (x, d) => Number(Math.round(Number(`${Number(x)}e${d}`)) + `e-${d}`);
const f0 = (x) => rnd(x, 0).toLocaleString("en-US");
const f1 = (x) => rnd(x, 1).toFixed(1);
const f3 = (x) => rnd(x, 3).toFixed(3);
const POL = ["RR", "PRIORITY", "LOTTERY", "MLFQ"];
const B = N.baseline, W = N.wake, S = N.share, G = N.game, A = N.aging, ov = N.overhead;
const T1 = "0.1 s";
const conv = N.converge;
const convKeys = Object.keys(conv).map(Number).sort((a, b) => a - b);
const ovN = Object.keys(ov.RR).map(Number).sort((a, b) => a - b);
const ov8 = ovN.includes(8) ? 8 : ovN[Math.floor(ovN.length / 2)];
const turnGain = (1 - B.MLFQ.mix.turnaround.mean / B.RR.mix.turnaround.mean) * 100;
const smp = N.sampling[T1];

// Tighter spacing than the final report, to fit two pages.
const Pc = (text, opts = {}) => P(text, { after: 60, ...opts });
const body = [];
const add = (...xs) => xs.forEach((x) => (Array.isArray(x) ? body.push(...x) : body.push(x)));

// Title block, as in the abstract.
add(new Paragraph({
  children: [new TextRun({ text: "Beyond Round-Robin: Implementing and Evaluating Priority, Lottery, and MLFQ Schedulers in xv6", bold: true, size: 28, font: HEAD_FONT })],
  alignment: AlignmentType.CENTER, spacing: { after: 80 },
}));
add(new Paragraph({
  children: [new TextRun({ text: "Operating System Term Project — Progress Report, Fall 2026", size: 21, font: HEAD_FONT })],
  alignment: AlignmentType.CENTER, spacing: { after: 40 },
}));
add(new Paragraph({
  children: [new TextRun({ text: "Team: [Member 1 Name, Student ID]  ·  [Member 2 Name, Student ID]  ·  Submitted: October 20, 2026", size: 19 })],
  alignment: AlignmentType.CENTER, spacing: { after: 120 },
  border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 6 } },
}));

// 1. Status
add(H1("1. Status"));
add(Pc(`We are ahead of the schedule in our abstract. Everything planned for October 20 and for November 10 is finished, and so are the stretch goals we had planned for the final report. All four schedulers run on xv6-riscv rev5 and pass xv6's \`usertests\` on three CPUs, and a first complete evaluation has been run: ${f0(N.total.runs)} workload runs in ${N.total.configs} boots of QEMU, with no kernel panic.`));
add(table(["Date", "Milestone in the abstract", "Status on October 20"], [
  ["Oct 20", "Toolchain; accounting fields; `getprocinfo()` and `ps`; priority scheduler", "Done, with accounting at 0.1 µs resolution in addition to ticks"],
  ["Nov 10", "Lottery and MLFQ; `schedtest`; first results", "Done: nine workloads, a scripted evaluation harness, full results"],
  ["Dec 29", "MLFQ tuning, multi-core results, instructor feedback, final report", "Tuning, 10 ms tick and 3-CPU experiments done; report drafted; feedback still to come"],
], [0.1, 0.45, 0.45], "Progress against the timeline in the abstract."));

// 2. Work completed
add(H1("2. Work Completed"));
add(bullets([
  "**Schedulers.** All four policies share one dispatch path (`pickproc()` and `runproc()` in `kernel/proc.c`) and are selected with `make qemu SCHEDULER=RR|PRIORITY|LOTTERY|MLFQ`. The scan takes one process lock at a time and re-checks the chosen process after locking it again, so two CPUs never run the same process. Priority 0–20 with aging; lottery with a xorshift64* generator seeded from the time counter at boot; MLFQ with three levels (quanta 1, 2, 4 ticks) and a periodic boost. Tick length, quanta, boost period and aging threshold are build options.",
  "**Accounting and interfaces.** Each process records creation, first run, exit, and its running, waiting and sleeping time, both in ticks and with the 10 MHz RISC-V time counter, including the delay from every wakeup to the next run. Four system calls (`setpriority`, `settickets`, `getprocinfo`, `getschedstat`), a `ps` command, and an extended Ctrl-P listing.",
  "**Evaluation tools.** `schedtest` forks CPU-bound, I/O-bound, mixed, ticket-weighted, prioritized, \"gaming\" and phase-changing workloads. A Python harness builds each configuration, boots QEMU, runs the workloads and collects CSV files (the whole evaluation takes about an hour); an analysis script produces every figure and number. Both members can rebuild and test the project with one setup script and a one-minute self-test.",
]));

// 3. Preliminary results
add(H1("3. Preliminary Results"));
add(table(["Measure (one CPU, 0.1 s tick)", ...POL], [
  ["`mix` turnaround, 3 CPU- + 3 I/O-bound (ms)", ...POL.map((p) => f0(B[p].mix.turnaround.mean))],
  ["Wakeup latency of I/O-bound processes (ms)", ...POL.map((p) => f1(W[p][T1].mean))],
  ["CPU share with tickets 10/20/30/40 (%)", ...POL.map((p) => S[p].shares.map(f1).join(" / "))],
  ["Jain's index, 4 equal processes, 100 ticks", ...POL.map((p) => f3(N.fair[p].jain.mean))],
  [`Cost of one scheduling decision, ${ov8} processes (µs)`, ...POL.map((p) => f1(ov[p][ov8].us.mean))],
], [0.36, 0.16, 0.16, 0.16, 0.16], `Main results so far; means over 5–${B.MLFQ.mix.turnaround.n} runs per cell.`, { numericFrom: 1 }));
add(bullets([
  `**Lottery** is the only policy that follows tickets, and it is fair only on average: the error of one run's shares falls from ${f1(conv[convKeys[0]].mean)} to ${f1(conv[convKeys[convKeys.length - 1]].mean)} percentage points as the run grows from ${convKeys[0]} to ${convKeys[convKeys.length - 1]} ticks.`,
  `**Priority** without aging starves every lower-priority process (none of them ran in any of ${A["0"].low_share.n} runs); with aging after 2 ticks they first run at about ticks ${f0(A["2"].children["6"].first_run_ticks)}, ${f0(A["2"].children["13"].first_run_ticks)} and ${f0(A["2"].children["20"].first_run_ticks)}.`,
  `**MLFQ** cuts the I/O-bound processes' wakeup latency from ${f1(W.RR[T1].mean)} to ${f1(W.MLFQ[T1].mean)} ms and the \`mix\` turnaround by ${f0(turnGain)}% against RR. The textbook demotion rule can be **gamed**: a process that sleeps just before each tick is never charged a tick and stays in the top queue. Against three such processes, three CPU-bound ones receive only ${f1(G.original.hog_share.mean)}% of the CPU (a fair share would be 50%). Charging the CPU time used at each level, measured with the time counter, raises this to ${f1(G.strict.hog_share.mean)}%.`,
]));

// 4. Problems and solutions
add(H1("4. Problems Encountered and Solutions"));
add(bullets([
  `**A 0.1 s tick is too coarse to measure.** Tick sampling charged an I/O-bound process ${f1(smp.tick_run_ms)} ms of CPU where the time counter measured ${f1(smp.counter_run_ms)} ms. We added time-counter accounting next to the tick counts, and \`getprocinfo()\` includes the slice still in progress.`,
  "**MLFQ needed more than the textbook rules.** At first its wakeup latency was worse than RR's, because a woken process waited for the running one's whole quantum; it now preempts at the next tick when a higher level is waiting. The gaming problem led to demotion by CPU time used at each level, checked at tick boundaries. The original rule remains as a build option (`MLFQSTRICT=0`) for comparison.",
  `**QEMU's speed varies between boots.** One unit of work took ${f1(N.calib.min)}–${f1(N.calib.max)} ms depending on the boot (${f0(N.calib.spread_pct)}%). Every boot now starts with a calibration run, and each policy runs in three interleaved boots so that the error bars include this variation.`,
  "**Workload bugs.** gcc removed the busy loop entirely (fixed with a `volatile` accumulator), and reports sent by 16 children through one pipe interleaved, since xv6's pipe writes are not atomic once the buffer fills (each child now writes its own file).",
]));

// 5. Changes from the abstract
add(H1("5. Changes from the Abstract"));
add(Pc("We added a fourth system call, `getschedstat()`, to measure the cost of scheduling decisions and record the policy, its parameters and the random seed. We added wakeup latency after every sleep as a response measure, because first-run response time mostly reflects fork order. Share experiments now run to a common deadline, with a separate `fair` workload for Jain's index. MLFQ was changed as described in Section 4. Tuning moved the default boost period from 40 to 20 ticks."));

// 6. Remaining work
add(H1("6. Remaining Work"));
add(bullets([
  "**By November 10:** slides for the 25-minute presentation and a demonstration of four behaviours: lottery shares, starvation and aging, interactive response under RR and MLFQ, and gaming MLFQ. The demonstration kernels are prebuilt, so nothing is compiled in class. Since our experiments run on a desktop machine, **we would like to ask whether a pre-recorded demonstration may be used** if a live run is not possible.",
  "**By December 29:** incorporate the feedback on this report and the presentation, re-run any affected experiments with the scripts, and finish the final report (currently 14 of the 15 allowed pages). If time permits, we will compare with stride scheduling, which removes lottery's short-run variance.",
]));

// 7. Division of work
add(H1("7. Division of Work"));
add(table(["Member", "Role", "Work so far"], [
  ["[Member 1 Name, Student ID]", "Kernel", "Scheduling policies and dispatch path, tick handling in `trap.c`, locking and multi-core correctness, MLFQ preemption and demotion rule, random number generator, `usertests` validation"],
  ["[Member 2 Name, Student ID]", "Interfaces and evaluation", "System calls, `ps`, `schedtest` and its workloads, time-counter accounting, QEMU harness, analysis and figures"],
  ["Both", "", "Design decisions, testing, abstract and this report, draft of the final report"],
], [0.25, 0.17, 0.58], "Division of work."));

// ------------------------------------------------------------------ document
const doc = new Document({
  creator: "OS Term Project team",
  title: "Beyond Round-Robin: Priority, Lottery, and MLFQ Schedulers in xv6 — Progress Report",
  styles: {
    default: { document: { run: { font: BODY_FONT, size: 20 } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: HEAD_FONT, size: 22, bold: true },
        paragraph: { spacing: { before: 140, after: 60 }, outlineLevel: 0, keepNext: true } },
    ],
  },
  numbering: {
    config: [
      { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT,
        style: { paragraph: { indent: { left: 300, hanging: 220 } } } }] },
    ],
  },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1020, bottom: 1020, left: 1247, right: 1247 },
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

const out = path.join(HERE, "Progress_Report_xv6_Scheduling.docx");
Packer.toBuffer(doc).then((buf) => { fs.writeFileSync(out, buf); console.log("wrote", out); });
