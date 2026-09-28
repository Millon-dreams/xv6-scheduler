//
// Scheduling policies, their tunable parameters, and the two structures that
// the kernel shares with user space (getprocinfo() and getschedstat()).
//
// The policy is selected at build time, e.g. "make qemu SCHEDULER=MLFQ".
// The Makefile turns that into -DSCHEDULER=SCHED_MLFQ.
//

#define SCHED_RR        0       // default xv6 round-robin, one tick per turn
#define SCHED_PRIORITY  1       // static priority + aging
#define SCHED_LOTTERY   2       // proportional share by tickets
#define SCHED_MLFQ      3       // multi-level feedback queue

#ifndef SCHEDULER
#define SCHEDULER SCHED_RR
#endif

// ---- priority scheduling ---------------------------------------------------
// 0 is the highest priority, 20 the lowest; new processes start at 10.
#define PRIO_HIGH       0
#define PRIO_LOW        20
#define PRIO_DEFAULT    10

// A RUNNABLE process that has waited this many ticks without running moves up
// one priority level (aging).  The boost is given up again once it runs.
// 0 disables aging, which is how the starvation of low-priority work is shown.
#ifndef AGING_TICKS
#define AGING_TICKS     5
#endif

// ---- lottery scheduling ---------------------------------------------------
#define TICKETS_DEFAULT 10
#define TICKETS_MAX     100000

// ---- MLFQ ----------------------------------------------------------------
// NMLFQ queues with a quantum of MLFQ_Qi ticks at level i; 1, 2, 4 by default
// (make MLFQQUANTA="2 4 8" to change them).
#define NMLFQ           3
#ifndef MLFQ_Q0
#define MLFQ_Q0         1
#endif
#ifndef MLFQ_Q1
#define MLFQ_Q1         2
#endif
#ifndef MLFQ_Q2
#define MLFQ_Q2         4
#endif

// Every MLFQ_BOOST_TICKS ticks every process is moved back to the top queue.
// 0 disables the boost.  20 is the best period found by the tuning
// experiment (report, Section 5.5).
#ifndef MLFQ_BOOST_TICKS
#define MLFQ_BOOST_TICKS 20
#endif

// How a process earns its demotion.
//  0: the original rule -- a process that uses a whole quantum in one go
//     drops a level, one that sleeps first keeps its level.  A process that
//     always sleeps just before the quantum (or the tick) runs out can keep
//     the top queue forever.
//  1: OSTEP's improved rule -- the CPU time a process uses at a level is
//     added up across sleeps, measured with the time counter rather than by
//     sampling ticks, and once it reaches the level's allotment (its quantum)
//     the process drops a level however it spent the time.
#ifndef MLFQ_STRICT
#define MLFQ_STRICT     1
#endif

// ---- timer tick -----------------------------------------------------------
// Cycles of the RISC-V time counter (10 MHz under qemu) between timer
// interrupts.  xv6's default of 1000000 is about 0.1 s; TICKCYCLES=100000
// gives a 10 ms tick.
#ifndef TICK_CYCLES
#define TICK_CYCLES 1000000
#endif

// The time counter's frequency under the qemu virt machine, used to turn
// cycles into microseconds when reporting scheduling overhead.
#define TIMEBASE_HZ 10000000

// ---- process states, as reported by getprocinfo() -------------------------
// Same numbering as enum procstate in proc.h.
#define PS_UNUSED       0
#define PS_USED         1
#define PS_SLEEPING     2
#define PS_RUNNABLE     3
#define PS_RUNNING      4
#define PS_ZOMBIE       5

// Per-process accounting, filled in by getprocinfo().  All times are in
// clock ticks (see TICK_CYCLES; by default one tick is about 0.1 s).
struct procinfo {
  int pid;
  int ppid;
  int state;            // PS_*
  int priority;         // base priority, set by setpriority()
  int eprio;            // effective priority, after aging
  int tickets;          // lottery tickets
  int level;            // MLFQ queue level, 0 is the top queue
  int nsched;           // how often the scheduler picked this process
  int ctime;            // tick at which the process was created
  int firstrun;         // tick at which it first ran, -1 if it never ran
  int etime;            // tick at which it exited, 0 while it is alive
  int rtime;            // ticks spent RUNNING
  int wtime;            // ticks spent RUNNABLE but not running
  int stime;            // ticks spent SLEEPING
  int nwake;            // wakeups from sleep that led to a dispatch
  // The same times in cycles of the RISC-V time counter (TIMEBASE_HZ).
  uint64 ctime_cyc;     // creation
  uint64 first_cyc;     // first dispatch, 0 if it never ran
  uint64 run_cyc;       // total time RUNNING
  uint64 wait_cyc;      // total time RUNNABLE, waiting for a CPU
  uint64 wake_cyc;      // part of wait_cyc that directly followed a wakeup
  uint64 wake_max;      // longest single wakeup-to-run delay
  uint64 lvl_run[NMLFQ];// part of run_cyc spent at each MLFQ level
  uint64 sz;            // size of the user image in bytes
  char name[16];
};

// System-wide scheduler statistics, filled in by getschedstat().
struct schedstat {
  int policy;           // SCHED_*
  int ncpu;             // CPUs that have run the scheduler
  int ticks;            // current value of the global tick counter
  int nrunnable;        // processes RUNNABLE or RUNNING right now
  int quantum[NMLFQ];   // quantum of each MLFQ level, in ticks
  int boost_ticks;      // MLFQ boost period
  int aging_ticks;      // priority aging threshold
  int tick_cycles;      // time-counter cycles per tick
  int mlfq_strict;      // MLFQ demotion rule, see MLFQ_STRICT
  uint64 seed;          // seed of the kernel's random number generator
  uint64 decisions;     // scheduling decisions taken
  uint64 cycles;        // time-counter cycles spent taking them
  uint64 switches;      // context switches into a user process
  uint64 now;           // time counter when the call was made
  char name[16];        // policy name, e.g. "MLFQ"
};
