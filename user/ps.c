//
// ps -- list the processes, with the scheduling fields and the per-process
// time accounting added for this project.  RUN, WAIT and SLEEP are in ticks;
// CPUms is the running time measured with the time counter.
//
// usage: ps [-a]
//        -a  also list kernel-internal processes (init and sh are always shown)
//
#include "kernel/types.h"
#include "kernel/sched.h"
#include "user/user.h"

#define MAXPROC 64

static struct procinfo info[MAXPROC];

static char *statename[] = {
  [PS_UNUSED]   "unused",
  [PS_USED]     "used",
  [PS_SLEEPING] "sleep",
  [PS_RUNNABLE] "runble",
  [PS_RUNNING]  "run",
  [PS_ZOMBIE]   "zombie",
};

// xv6's printf has no field widths, so pad by hand.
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

int
main(int argc, char *argv[])
{
  struct schedstat st;
  int i, n;

  if(getschedstat(&st) < 0){
    fprintf(2, "ps: getschedstat failed\n");
    exit(1);
  }

  n = getprocinfo(info, MAXPROC);
  if(n < 0){
    fprintf(2, "ps: getprocinfo failed\n");
    exit(1);
  }

  printf("scheduler %s   cpus %d   uptime %d ticks   runnable %d\n",
         st.name, st.ncpu, st.ticks, st.nrunnable);

  text("PID", 5);
  text("PPID", 6);
  text("NAME", 10);
  text("STATE", 8);
  text("PRI", 4);
  text("EPRI", 5);
  text("TKTS", 6);
  text("LVL", 4);
  text("CTIME", 7);
  text("RESP", 6);
  text("RUN", 6);
  text("CPUms", 7);
  text("WAIT", 6);
  text("SLEEP", 7);
  printf("NSCHED\n");

  for(i = 0; i < n; i++){
    struct procinfo *p = &info[i];
    int state = p->state;

    if(argc < 2 && state == PS_USED)
      continue;                 // still being set up; nothing useful to show

    field(p->pid, 5);
    field(p->ppid, 6);
    text(p->name[0] ? p->name : "?", 10);
    text(state >= 0 && state <= PS_ZOMBIE ? statename[state] : "???", 8);
    field(p->priority, 4);
    field(p->eprio, 5);
    field(p->tickets, 6);
    field(p->level, 4);
    field(p->ctime, 7);
    // response time: ticks from creation to the first time it ran.
    if(p->firstrun < 0)
      text("-", 6);
    else
      field(p->firstrun - p->ctime, 6);
    field(p->rtime, 6);
    // Running time from the time counter; RUN above is sampled at ticks.
    field((int)(p->run_cyc * 1000 / TIMEBASE_HZ), 7);
    field(p->wtime, 6);
    field(p->stime, 7);
    printf("%d\n", p->nsched);
  }

  exit(0);
}
