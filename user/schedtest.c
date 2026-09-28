//
// schedtest -- workload suite for comparing the four xv6 schedulers.
//
// usage: schedtest [-c] <workload> [nproc] [work]
//
// Fixed-work children, for turnaround, waiting and response time.  The third
// argument is how many units of work each child does (one unit is about one
// tick of CPU time).
//
//   cpu      nproc CPU-bound children (tight loops)
//   io       nproc I/O-bound children (a short burst, then pause(1))
//   mix      half CPU-bound, half I/O-bound
//   trace    CPU-bound children that report progress as they run, for demos
//
// Fixed-duration children, for CPU share: every child spins until the same
// deadline, so the CPU each one got is decided by the policy and not by the
// amount of work handed out.  The third argument is how many ticks to run.
//
//   fair     children with equal tickets and priority (short-term fairness)
//   lottery  children with 1x, 2x, 3x ... the default number of tickets
//   prio     children with priorities spread over 0 (highest) to 20 (lowest)
//   game     half CPU-bound, half "gamers" that compute for 0.3 units (about
//            a quarter of a tick) and then sleep until the next tick; three
//            of them fit well inside one tick, so they almost never hold the
//            CPU when a timer interrupt arrives (the MLFQ gaming attack)
//
// A workload whose behaviour changes, for the MLFQ boost:
//
//   phase    half the children are CPU-bound until 10*work ticks have passed;
//            the other half compute for `work` units and then turn
//            interactive for 4*work bursts.  Their wakeup latency in that
//            second phase shows whether MLFQ noticed the change.
//
// Each child measures itself with getprocinfo() and leaves the result in a
// file of its own, which the parent reads once every child has exited.  (A
// shared pipe does not work: xv6's pipewrite() is not atomic once the 512-byte
// buffer fills, so reports from children that finish together interleave.)
// The parent prints a per-process table and then the summary used for the
// evaluation.  With -c it also prints one line per process and one per run,
// starting with "@P," and "@S,", for tools/runexp.py.
//
#include "kernel/types.h"
#include "kernel/fcntl.h"
#include "kernel/sched.h"
#include "user/user.h"

#define MAXKIDS 16
#define MAXPROC 64

#define CPU_BOUND 0
#define IO_BOUND  1
#define PHASED    2
#define GAMER     3

static char *kindname[] = { "cpu", "io", "phase", "gamer" };

// One unit of work: inner iterations of a tight loop.  Sized so that a unit
// costs about one tick of CPU time under qemu on the machine this was written
// on; raise or lower it if a run is too short or too slow to sit through.
#define SPIN 80000000

enum { W_CPU, W_IO, W_MIX, W_LOTTERY, W_PRIO, W_TRACE, W_PHASE, W_FAIR,
       W_GAME };

// What a child reports back to the parent.  *_cyc are in cycles of the
// RISC-V time counter; the wake* fields cover only the interactive part of
// the child's life (all of it for I/O-bound children, the second phase for
// phased ones, none for CPU-bound ones).
struct rec {
  int pid;
  int kind;
  int tickets;
  int priority;
  int level;                    // MLFQ level it ended up in
  int done;                     // units of work finished
  int ctime;                    // ticks
  int firstrun;
  int etime;                    // uptime() just before exiting
  int rtime;
  int wtime;
  int stime;
  int nsched;
  int nwake;
  uint64 turn_cyc;
  uint64 resp_cyc;
  uint64 run_cyc;
  uint64 wait_cyc;
  uint64 wake_cyc;
  uint64 wake_max;
  uint64 lvl_cyc[NMLFQ];        // running time at each MLFQ level
};

static struct procinfo info[MAXPROC];

// ---------------------------------------------------------------- printing

static void
pad(int width, int used)
{
  while(used++ < width)
    write(1, " ", 1);
}

static int
digits(int n)
{
  int d = 1;

  if(n < 0){
    d++;
    n = -n;
  }
  while(n >= 10){
    n /= 10;
    d++;
  }
  return d;
}

static void
field(int n, int width)
{
  printf("%d", n);
  pad(width, digits(n));
}

static void
text(char *s, int width)
{
  printf("%s", s);
  pad(width, strlen(s));
}

// Print a value that has been scaled by 1000 as d.ddd
static void
milli(uint64 v)
{
  printf("%d.%d%d%d", (int)(v / 1000), (int)(v / 100 % 10),
         (int)(v / 10 % 10), (int)(v % 10));
}

// Time-counter cycles to microseconds.
static uint64
us(uint64 cyc)
{
  return cyc * 1000000 / TIMEBASE_HZ;
}

// ---------------------------------------------------------------- workloads

// The accumulator is volatile so that gcc cannot replace the loop with a
// closed form, which would make the workload take no time at all.
static volatile uint64 sink;

static void
spin(int units)
{
  for(int u = 0; u < units; u++)
    for(int i = 0; i < SPIN; i++)
      sink = sink + i;
}

static int
cpu_work(int units, int trace)
{
  for(int u = 0; u < units; u++){
    spin(1);
    if(trace)
      printf("pid %d: %d/%d done at tick %d\n", getpid(), u + 1, units,
             uptime());
  }
  return units;
}

// Spin until the deadline, in tenths of a unit so that the deadline is not
// overshot by much, and report how much work got done.  Used by the CPU-share
// experiments, where every child has to stop at the same moment.
static int
cpu_until(int deadline)
{
  int tenths = 0;

  while(uptime() < deadline){
    for(int i = 0; i < SPIN / 10; i++)
      sink = sink + i;
    tenths++;
  }
  return tenths / 10;
}

// The gaming attack on MLFQ: pause(1) returns just after a tick, so spinning
// for 0.3 units (about a quarter of a tick) and then sleeping again means the
// process is almost never the one running when the timer interrupts, and a
// rule that only counts the ticks a process is caught running never demotes
// it.  Three gamers together stay well inside one tick.
static int
game_until(int deadline)
{
  int tenths = 0;

  while(uptime() < deadline){
    for(int k = 0; k < 3; k++){
      for(int i = 0; i < SPIN / 10; i++)
        sink = sink + i;
      tenths++;
    }
    pause(1);
  }
  return tenths / 10;
}

// A short burst of computation followed by a sleep, the way an interactive
// program alternates between thinking and waiting for input.
static int
io_work(int units)
{
  for(int u = 0; u < units; u++){
    for(int i = 0; i < SPIN / 20; i++)
      sink = sink + i;
    pause(1);
  }
  return units;
}

// ---------------------------------------------------------------- the child

static int
myinfo(struct procinfo *out)
{
  int pid = getpid();
  int n = getprocinfo(info, MAXPROC);

  for(int i = 0; i < n; i++){
    if(info[i].pid == pid){
      *out = info[i];
      return 0;
    }
  }
  return -1;
}

static void
getmyinfo(struct procinfo *out)
{
  if(myinfo(out) < 0){
    fprintf(2, "schedtest: cannot find my own procinfo\n");
    exit(1);
  }
}

// The file child i reports through: "st.<i>".
static char*
recname(int i)
{
  static char name[8];

  name[0] = 's';
  name[1] = 't';
  name[2] = '.';
  name[3] = '0' + i / 10;
  name[4] = '0' + i % 10;
  name[5] = 0;
  return name;
}

// deadline is 0 for the fixed-work workloads, or the tick at which the
// fixed-duration ones must stop.
static void
child(int idx, int kind, int units, int trace, int deadline)
{
  int fd;
  struct procinfo pre, pi;
  struct schedstat st;
  struct rec r;
  int done;

  memset(&pre, 0, sizeof(pre));
  if(kind == CPU_BOUND && deadline > 0)
    done = cpu_until(deadline);
  else if(kind == CPU_BOUND)
    done = cpu_work(units, trace);
  else if(kind == IO_BOUND)
    done = io_work(units);
  else if(kind == GAMER)
    done = game_until(deadline);
  else {
    done = cpu_work(units, 0);
    getmyinfo(&pre);            // wakeups from here on are the second phase
    done += io_work(4 * units);
  }

  getmyinfo(&pi);
  getschedstat(&st);

  r.pid = pi.pid;
  r.kind = kind;
  r.tickets = pi.tickets;
  r.priority = pi.priority;
  r.level = pi.level;
  r.done = done;
  r.ctime = pi.ctime;
  r.firstrun = pi.firstrun;
  r.etime = uptime();           // the kernel's etime is set after we exit
  r.rtime = pi.rtime;
  r.wtime = pi.wtime;
  r.stime = pi.stime;
  r.nsched = pi.nsched;
  r.turn_cyc = st.now - pi.ctime_cyc;
  r.resp_cyc = pi.first_cyc - pi.ctime_cyc;
  r.run_cyc = pi.run_cyc;
  r.wait_cyc = pi.wait_cyc;
  r.nwake = pi.nwake - pre.nwake;
  r.wake_cyc = pi.wake_cyc - pre.wake_cyc;
  r.wake_max = pi.wake_max;     // phased: may include the first phase
  for(int i = 0; i < NMLFQ; i++)
    r.lvl_cyc[i] = pi.lvl_run[i];
  if(kind == CPU_BOUND){
    r.nwake = 0;
    r.wake_cyc = 0;
    r.wake_max = 0;
  }

  // All measurements are taken; the file I/O below no longer affects them.
  if((fd = open(recname(idx), O_CREATE | O_TRUNC | O_WRONLY)) < 0 ||
     write(fd, &r, sizeof(r)) != sizeof(r)){
    fprintf(2, "schedtest: cannot write %s\n", recname(idx));
    exit(1);
  }
  close(fd);
  exit(0);
}

// ---------------------------------------------------------------- the parent

// Read child i's report and remove the file.
static int
readrec(int i, struct rec *r)
{
  int fd, n;

  if((fd = open(recname(i), O_RDONLY)) < 0)
    return -1;
  n = read(fd, r, sizeof(*r));
  close(fd);
  unlink(recname(i));
  return n == sizeof(*r) ? 0 : -1;
}

// Jain's fairness index over x[], scaled by 1000.
static uint64
jain(uint64 *x, int n)
{
  uint64 s1 = 0, s2 = 0;

  for(int i = 0; i < n; i++){
    s1 += x[i];
    s2 += x[i] * x[i];
  }
  if(n == 0 || s2 == 0)
    return 0;
  return 1000 * s1 * s1 / (n * s2);
}

static void
report(char *wname, struct rec *r, int n, struct schedstat *before,
       struct schedstat *after, int units, int csv)
{
  uint64 total = 0, xs[MAXKIDS], xt[MAXKIDS];
  uint64 sturn = 0, swait = 0, sresp = 0, swake = 0, wmax = 0;
  int i, ncpu = 0, nwake = 0, maxwait = 0;
  uint64 decisions, cycles;

  for(i = 0; i < n; i++)
    total += r[i].run_cyc;
  if(total == 0)
    total = 1;

  printf("\n");
  text("PID", 5);
  text("KIND", 6);
  text("TKTS", 5);
  text("PRI", 4);
  text("LVL", 4);
  text("WORK", 5);
  text("TURN", 5);
  text("RESP", 5);
  text("WAIT", 5);
  text("RUN", 5);
  text("SLEEP", 6);
  text("NSCHED", 7);
  printf("SHARE%%\n");

  for(i = 0; i < n; i++){
    int turn = r[i].etime - r[i].ctime;
    int resp = r[i].firstrun < 0 ? -1 : r[i].firstrun - r[i].ctime;

    sturn += r[i].turn_cyc;
    swait += r[i].wait_cyc;
    sresp += r[i].resp_cyc;
    swake += r[i].wake_cyc;
    nwake += r[i].nwake;
    if(r[i].wake_max > wmax)
      wmax = r[i].wake_max;
    if(r[i].wtime > maxwait)
      maxwait = r[i].wtime;
    if(r[i].kind == CPU_BOUND){
      xs[ncpu] = r[i].run_cyc;
      xt[ncpu] = r[i].run_cyc / r[i].tickets;
      ncpu++;
    }

    field(r[i].pid, 5);
    text(kindname[r[i].kind], 6);
    field(r[i].tickets, 5);
    field(r[i].priority, 4);
    field(r[i].level, 4);
    field(r[i].done, 5);
    field(turn, 5);
    field(resp, 5);
    field(r[i].wtime, 5);
    field(r[i].rtime, 5);
    field(r[i].stime, 6);
    field(r[i].nsched, 7);
    milli(r[i].run_cyc * 100000 / total);
    printf("\n");
  }
  printf("(times in ticks; SHARE from the time counter)\n");

  printf("\naverages over %d processes, from the time counter (ms)\n", n);
  printf("  turnaround      "); milli(us(sturn) / n); printf("\n");
  printf("  waiting         "); milli(us(swait) / n); printf("\n");
  printf("  response        "); milli(us(sresp) / n); printf("\n");
  if(nwake > 0){
    printf("  wakeup latency  "); milli(us(swake) / nwake);
    printf(" (mean of %d), max ", nwake); milli(us(wmax)); printf("\n");
  }
  printf("  longest wait %d ticks (starvation)\n", maxwait);

  // Jain's fairness index, J = (sum x)^2 / (n * sum x^2); 1.000 means every
  // process got the same.  Only the CPU-bound processes are counted: an
  // I/O-bound one gives up the CPU voluntarily, so counting it would report
  // unfairness where there is none.
  printf("  fairness over %d cpu-bound processes: equal share ", ncpu);
  milli(jain(xs, ncpu));
  printf(", per ticket ");
  milli(jain(xt, ncpu));
  printf("\n");

  decisions = after->decisions - before->decisions;
  cycles = after->cycles - before->cycles;
  printf("\nscheduling overhead: %ld decisions, %ld context switches\n",
         decisions, after->switches - before->switches);
  if(decisions > 0){
    printf("  per decision ");
    milli(cycles * 1000 / decisions);
    printf(" cycles = ");
    milli(us(cycles * 1000 / decisions));
    printf(" us\n");
  }

  if(!csv)
    return;
  for(i = 0; i < n; i++){
    printf("@P,%s,%d,%s,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d,", wname, r[i].pid,
           kindname[r[i].kind], r[i].tickets, r[i].priority, r[i].level,
           r[i].done, r[i].ctime, r[i].firstrun, r[i].etime, r[i].rtime,
           r[i].wtime, r[i].stime, r[i].nsched);
    printf("%ld,%ld,%ld,%ld,%ld,%ld,%d,%ld,%ld,%ld\n", us(r[i].turn_cyc),
           us(r[i].resp_cyc), us(r[i].run_cyc), us(r[i].wait_cyc),
           us(r[i].wake_cyc), us(r[i].wake_max), r[i].nwake,
           us(r[i].lvl_cyc[0]), us(r[i].lvl_cyc[1]), us(r[i].lvl_cyc[2]));
  }
  printf("@S,%s,%s,%d,%d,%d,%d,%d,%d,%d,%d,%d,", wname, after->name,
         after->ncpu, n, units, after->tick_cycles, after->quantum[0],
         after->quantum[1], after->quantum[2], after->boost_ticks,
         after->aging_ticks);
  printf("%ld,%ld,%ld,%ld,%d,%lu\n", decisions, cycles,
         after->switches - before->switches, us(after->now - before->now),
         after->mlfq_strict, after->seed);
}

static void
usage(void)
{
  fprintf(2, "usage: schedtest [-c] cpu|io|mix|trace|fair|lottery|prio|game|"
             "phase [nproc] [work]\n");
  exit(1);
}

int
main(int argc, char *argv[])
{
  static struct rec recs[MAXKIDS];   // static: the user stack is one page
  struct schedstat before, after;
  int workload, nproc = 4, units = 0, csv = 0;
  int i, n, kind, trace = 0, deadline = 0, byduration;
  char *wname;

  if(argc > 1 && strcmp(argv[1], "-c") == 0){
    csv = 1;
    argc--;
    argv++;
  }
  if(argc < 2)
    usage();
  wname = argv[1];
  if(strcmp(wname, "cpu") == 0)
    workload = W_CPU;
  else if(strcmp(wname, "io") == 0)
    workload = W_IO;
  else if(strcmp(wname, "mix") == 0)
    workload = W_MIX;
  else if(strcmp(wname, "lottery") == 0)
    workload = W_LOTTERY;
  else if(strcmp(wname, "prio") == 0)
    workload = W_PRIO;
  else if(strcmp(wname, "trace") == 0)
    workload = W_TRACE;
  else if(strcmp(wname, "phase") == 0)
    workload = W_PHASE;
  else if(strcmp(wname, "fair") == 0)
    workload = W_FAIR;
  else if(strcmp(wname, "game") == 0)
    workload = W_GAME;
  else {
    usage();
    return 1;                   // not reached; keeps the compiler happy
  }

  byduration = workload == W_LOTTERY || workload == W_PRIO ||
               workload == W_FAIR || workload == W_GAME;

  if(argc > 2)
    nproc = atoi(argv[2]);
  if(argc > 3)
    units = atoi(argv[3]);
  if(units < 1)
    units = byduration ? 30 : (workload == W_PHASE ? 4 : 8);
  if(nproc < 1 || nproc > MAXKIDS){
    fprintf(2, "schedtest: nproc must be 1..%d\n", MAXKIDS);
    exit(1);
  }

  if(getschedstat(&before) < 0){
    fprintf(2, "schedtest: getschedstat failed\n");
    exit(1);
  }
  printf("scheduler %s, %d cpu(s), tick = %d cycles, %d ticks up\n",
         before.name, before.ncpu, before.tick_cycles, before.ticks);
  if(byduration){
    printf("workload %s, %d processes, %d ticks each\n", wname, nproc, units);
    deadline = before.ticks + units;
  } else if(workload == W_PHASE){
    printf("workload phase, %d processes, %d units then %d bursts\n",
           nproc, units, 4 * units);
    deadline = before.ticks + 10 * units;
  } else {
    printf("workload %s, %d processes, %d units of work each\n",
           wname, nproc, units);
  }
  if(before.policy == SCHED_MLFQ)
    printf("mlfq quanta %d/%d/%d ticks, boost every %d ticks, demotion %s\n",
           before.quantum[0], before.quantum[1], before.quantum[2],
           before.boost_ticks,
           before.mlfq_strict ? "by CPU time per level" : "per quantum");
  if(before.policy == SCHED_LOTTERY)
    printf("random seed %lu\n", before.seed);
  if(before.policy == SCHED_PRIORITY){
    if(before.aging_ticks > 0)
      printf("aging one level after %d ticks of waiting\n", before.aging_ticks);
    else
      printf("aging disabled\n");
  }

  // Keep the parent at the highest priority while it forks, so that a child
  // given priority 0 cannot hold up the forks of the others.
  if(workload == W_PRIO)
    setpriority(0, PRIO_HIGH);

  for(i = 0; i < nproc; i++){
    int pid = fork();

    if(pid < 0){
      fprintf(2, "schedtest: fork failed\n");
      nproc = i;
      break;
    }
    if(pid > 0){
      // Give each child a different share or priority, so that the policies
      // have something to tell apart.  The parent does it straight after the
      // fork: a child that set its own would keep the inherited value until
      // it first ran -- which, for a low-priority child, may be never.
      if(workload == W_LOTTERY)
        settickets(pid, TICKETS_DEFAULT * (i + 1));
      else if(workload == W_PRIO)
        setpriority(pid, (PRIO_LOW * i) / (nproc > 1 ? nproc - 1 : 1));
      continue;
    }
    if(pid == 0){
      kind = CPU_BOUND;
      if(workload == W_IO)
        kind = IO_BOUND;
      else if(workload == W_MIX && (i % 2) == 1)
        kind = IO_BOUND;
      else if(workload == W_PHASE && (i % 2) == 1)
        kind = PHASED;
      else if(workload == W_GAME && (i % 2) == 1)
        kind = GAMER;
      if(workload == W_TRACE)
        trace = 1;

      // In the phase workload only the CPU-bound children run to a deadline.
      child(i, kind, units, trace,
            kind == CPU_BOUND || kind == GAMER ? deadline : 0);
    }
  }

  // The parent sleeps in wait() and so does not compete with the workload.
  while(wait(0) > 0)
    ;

  if(getschedstat(&after) < 0){
    fprintf(2, "schedtest: getschedstat failed\n");
    exit(1);
  }

  for(i = 0, n = 0; i < nproc; i++){
    if(readrec(i, &recs[n]) < 0)
      fprintf(2, "schedtest: no report from child %d\n", i);
    else
      n++;
  }

  if(n > 0)
    report(wname, recs, n, &before, &after, units, csv);

  exit(0);
}
