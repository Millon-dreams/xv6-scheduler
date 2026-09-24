//
// schedtest -- workload suite for comparing the four xv6 schedulers.
//
// usage: schedtest <workload> [nproc] [work]
//
// Fixed-work children, for turnaround, waiting and response time.  The third
// argument is how many units of work each child does.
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
//   lottery  children with 1x, 2x, 3x ... the default number of tickets
//   prio     children with priorities spread over 0 (highest) to 20 (lowest)
//
// Each child measures itself with getprocinfo() and sends the result back to
// the parent over a pipe; the parent prints a per-process table and then the
// summary used for the evaluation: average turnaround, waiting and response
// time, the CPU share each process received, Jain's fairness index, the
// longest wait, and the average cost of one scheduling decision.
//
#include "kernel/types.h"
#include "kernel/sched.h"
#include "user/user.h"

#define MAXKIDS 16
#define MAXPROC 64

#define CPU_BOUND 0
#define IO_BOUND  1

// One unit of work: inner iterations of a tight loop.  Sized so that a unit
// costs about one tick of CPU time under qemu on the machine this was written
// on; raise or lower it if a run is too short or too slow to sit through.
#define SPIN 80000000

enum { W_CPU, W_IO, W_MIX, W_LOTTERY, W_PRIO, W_TRACE };

// What a child reports back to the parent.
struct rec {
  int pid;
  int kind;                     // CPU_BOUND or IO_BOUND
  int tickets;
  int priority;
  int level;                    // MLFQ level it ended up in
  int ctime;
  int firstrun;
  int etime;                    // uptime() just before exiting
  int rtime;
  int wtime;
  int stime;
  int nsched;
  int done;                     // units of work finished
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

// deadline is 0 for the fixed-work workloads, or the tick at which the
// fixed-duration ones must stop.
static void
child(int fd, int kind, int units, int trace, int deadline)
{
  struct procinfo pi;
  struct rec r;
  int done;

  if(deadline > 0)
    done = cpu_until(deadline);
  else if(kind == CPU_BOUND)
    done = cpu_work(units, trace);
  else
    done = io_work(units);

  if(myinfo(&pi) < 0){
    fprintf(2, "schedtest: cannot find my own procinfo\n");
    exit(1);
  }

  r.pid = pi.pid;
  r.kind = kind;
  r.tickets = pi.tickets;
  r.priority = pi.priority;
  r.level = pi.level;
  r.ctime = pi.ctime;
  r.firstrun = pi.firstrun;
  r.rtime = pi.rtime;
  r.wtime = pi.wtime;
  r.stime = pi.stime;
  r.nsched = pi.nsched;
  r.done = done;
  r.etime = uptime();           // the kernel's etime is set after we exit

  if(write(fd, &r, sizeof(r)) != sizeof(r)){
    fprintf(2, "schedtest: write failed\n");
    exit(1);
  }
  exit(0);
}

// ---------------------------------------------------------------- the parent

static int
readfull(int fd, char *buf, int n)
{
  int got = 0, m;

  while(got < n){
    if((m = read(fd, buf + got, n - got)) <= 0)
      return -1;
    got += m;
  }
  return 0;
}

static void
report(struct rec *r, int n, struct schedstat *before, struct schedstat *after)
{
  uint64 s1 = 0, s2 = 0, total = 0;
  int i, ncpu, maxwait = 0;
  int sumturn = 0, sumwait = 0, sumresp = 0;
  uint64 decisions, cycles;

  for(i = 0; i < n; i++)
    total += r[i].rtime;
  if(total == 0)
    total = 1;                  // nothing measurable ran; avoid dividing by 0

  printf("\n");
  text("PID", 5);
  text("KIND", 5);
  text("TKTS", 6);
  text("PRI", 4);
  text("LVL", 4);
  text("WORK", 6);
  text("TURN", 6);
  text("RESP", 6);
  text("WAIT", 6);
  text("RUN", 6);
  text("SLEEP", 7);
  text("NSCHED", 8);
  printf("SHARE%%\n");

  for(i = 0; i < n; i++){
    int turn = r[i].etime - r[i].ctime;
    int resp = r[i].firstrun < 0 ? -1 : r[i].firstrun - r[i].ctime;

    sumturn += turn;
    sumwait += r[i].wtime;
    sumresp += resp < 0 ? 0 : resp;
    if(r[i].wtime > maxwait)
      maxwait = r[i].wtime;

    field(r[i].pid, 5);
    text(r[i].kind == CPU_BOUND ? "cpu" : "io", 5);
    field(r[i].tickets, 6);
    field(r[i].priority, 4);
    field(r[i].level, 4);
    field(r[i].done, 6);
    field(turn, 6);
    field(resp, 6);
    field(r[i].wtime, 6);
    field(r[i].rtime, 6);
    field(r[i].stime, 7);
    field(r[i].nsched, 8);
    milli((uint64)r[i].rtime * 100000 / total);
    printf("\n");
  }

  printf("\naverages over %d processes (ticks)\n", n);
  printf("  turnaround  "); milli((uint64)sumturn * 1000 / n); printf("\n");
  printf("  waiting     "); milli((uint64)sumwait * 1000 / n); printf("\n");
  printf("  response    "); milli((uint64)sumresp * 1000 / n); printf("\n");
  printf("  longest wait %d (starvation)\n", maxwait);

  // Jain's fairness index, J = (sum x)^2 / (n * sum x^2); 1.000 means every
  // process got the same.  Only the CPU-bound processes are counted: an
  // I/O-bound one gives up the CPU voluntarily, so counting it would report
  // unfairness where there is none.
  ncpu = 0;
  for(i = 0; i < n; i++){
    if(r[i].kind != CPU_BOUND)
      continue;
    ncpu++;
    s1 += r[i].rtime;
    s2 += (uint64)r[i].rtime * r[i].rtime;
  }
  printf("  fairness over %d cpu-bound processes\n", ncpu);
  printf("    equal share  ");
  if(s2 == 0 || ncpu == 0)
    printf("n/a\n");
  else {
    milli(1000 * s1 * s1 / (ncpu * s2));
    printf("\n");
  }

  // The same index over the CPU time per ticket, which is what lottery
  // scheduling is supposed to equalize.
  s1 = s2 = 0;
  for(i = 0; i < n; i++){
    uint64 x;

    if(r[i].kind != CPU_BOUND)
      continue;
    x = (uint64)r[i].rtime * 1000 / r[i].tickets;
    s1 += x;
    s2 += x * x;
  }
  printf("    per ticket   ");
  if(s2 == 0 || ncpu == 0)
    printf("n/a\n");
  else {
    milli(1000 * s1 * s1 / (ncpu * s2));
    printf("\n");
  }

  decisions = after->decisions - before->decisions;
  cycles = after->cycles - before->cycles;
  printf("\nscheduling overhead\n");
  printf("  decisions %ld, context switches %ld\n", decisions,
         after->switches - before->switches);
  if(decisions > 0){
    printf("  per decision ");
    milli(cycles * 1000 / decisions);
    printf(" cycles = ");
    // The time counter runs at TIMEBASE_HZ, so one cycle is 1e9/TIMEBASE_HZ ns.
    milli(cycles * 1000 / decisions * (1000000000 / TIMEBASE_HZ));
    printf(" ns\n");
  }
}

static void
usage(void)
{
  fprintf(2, "usage: schedtest cpu|io|mix|lottery|prio|trace [nproc] [work]\n");
  exit(1);
}

int
main(int argc, char *argv[])
{
  struct schedstat before, after;
  struct rec recs[MAXKIDS];
  int workload, nproc = 4, units = 0;
  int fds[2], i, kind, trace = 0, deadline = 0, byduration;

  if(argc < 2)
    usage();
  if(strcmp(argv[1], "cpu") == 0)
    workload = W_CPU;
  else if(strcmp(argv[1], "io") == 0)
    workload = W_IO;
  else if(strcmp(argv[1], "mix") == 0)
    workload = W_MIX;
  else if(strcmp(argv[1], "lottery") == 0)
    workload = W_LOTTERY;
  else if(strcmp(argv[1], "prio") == 0)
    workload = W_PRIO;
  else if(strcmp(argv[1], "trace") == 0)
    workload = W_TRACE;
  else {
    usage();
    return 1;                   // not reached; keeps the compiler happy
  }

  byduration = workload == W_LOTTERY || workload == W_PRIO;

  if(argc > 2)
    nproc = atoi(argv[2]);
  if(argc > 3)
    units = atoi(argv[3]);
  if(units < 1)
    units = byduration ? 30 : 8;        // ticks to run, or units of work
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
    printf("workload %s, %d processes, %d ticks each\n", argv[1], nproc, units);
    deadline = before.ticks + units;
  } else {
    printf("workload %s, %d processes, %d units of work each\n",
           argv[1], nproc, units);
  }
  if(before.policy == SCHED_MLFQ)
    printf("mlfq quanta %d/%d/%d ticks, boost every %d ticks\n",
           before.quantum[0], before.quantum[1], before.quantum[2],
           before.boost_ticks);
  if(before.policy == SCHED_PRIORITY){
    if(before.aging_ticks > 0)
      printf("aging one level after %d ticks of waiting\n", before.aging_ticks);
    else
      printf("aging disabled\n");
  }

  if(pipe(fds) < 0){
    fprintf(2, "schedtest: pipe failed\n");
    exit(1);
  }

  for(i = 0; i < nproc; i++){
    int pid = fork();

    if(pid < 0){
      fprintf(2, "schedtest: fork failed\n");
      break;
    }
    if(pid == 0){
      close(fds[0]);

      kind = CPU_BOUND;
      if(workload == W_IO)
        kind = IO_BOUND;
      else if(workload == W_MIX && (i % 2) == 1)
        kind = IO_BOUND;
      if(workload == W_TRACE)
        trace = 1;

      // Give each child a different share or priority, so that the policies
      // have something to tell apart.
      if(workload == W_LOTTERY)
        settickets(0, TICKETS_DEFAULT * (i + 1));
      else if(workload == W_PRIO)
        setpriority(0, (PRIO_LOW * i) / (nproc > 1 ? nproc - 1 : 1));

      child(fds[1], kind, units, trace, deadline);
    }
  }
  close(fds[1]);

  // Read the children's reports as they finish; the parent sleeps in read()
  // and so does not compete for the CPU with the workload.
  for(i = 0; i < nproc; i++){
    if(readfull(fds[0], (char *)&recs[i], sizeof(recs[i])) < 0){
      fprintf(2, "schedtest: only %d of %d reports arrived\n", i, nproc);
      nproc = i;
      break;
    }
  }
  close(fds[0]);

  while(wait(0) > 0)
    ;

  if(getschedstat(&after) < 0){
    fprintf(2, "schedtest: getschedstat failed\n");
    exit(1);
  }

  if(nproc > 0)
    report(recs, nproc, &before, &after);

  exit(0);
}
