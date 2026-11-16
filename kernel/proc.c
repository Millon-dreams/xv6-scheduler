#include "types.h"
#include "param.h"
#include "memlayout.h"
#include "riscv.h"
#include "spinlock.h"
#include "proc.h"
#include "defs.h"
#include "sched.h"

_Static_assert(NMLFQ == sizeof(((struct proc *)0)->lvl_run) / sizeof(uint64),
               "struct proc's lvl_run[] must have NMLFQ entries");

struct cpu cpus[NCPU];

struct proc proc[NPROC];

struct proc *initproc;

int nextpid = 1;
struct spinlock pid_lock;

extern void forkret(void);
static void freeproc(struct proc *p);

extern char trampoline[]; // trampoline.S

// helps ensure that wakeups of wait()ing
// parents are not lost. helps obey the
// memory model when using p->parent.
// must be acquired before any p->lock.
struct spinlock wait_lock;

// Stamps the order in which processes are dispatched, so that policies can
// break ties round-robin (the RUNNABLE process with the smallest stamp is the
// one that has been waiting for the CPU longest).  Bumped with an atomic
// instruction, so it needs no lock of its own.
static uint64 seq_next = 1;

// Allocate a page for each process's kernel stack.
// Map it high in memory, followed by an invalid
// guard page.
void
proc_mapstacks(pagetable_t kpgtbl)
{
  struct proc *p;
  
  for(p = proc; p < &proc[NPROC]; p++) {
    char *pa = kalloc();
    if(pa == 0)
      panic("kalloc");
    uint64 va = KSTACK((int) (p - proc));
    kvmmap(kpgtbl, va, (uint64)pa, PGSIZE, PTE_R | PTE_W);
  }
}

// initialize the proc table.
void
procinit(void)
{
  struct proc *p;
  
  initlock(&pid_lock, "nextpid");
  initlock(&wait_lock, "wait_lock");
  for(p = proc; p < &proc[NPROC]; p++) {
      initlock(&p->lock, "proc");
      p->state = UNUSED;
      p->kstack = KSTACK((int) (p - proc));
  }
}

// Must be called with interrupts disabled,
// to prevent race with process being moved
// to a different CPU.
int
cpuid()
{
  int id = r_tp();
  return id;
}

// Return this CPU's cpu struct.
// Interrupts must be disabled.
struct cpu*
mycpu(void)
{
  int id = cpuid();
  struct cpu *c = &cpus[id];
  return c;
}

// Return the current struct proc *, or zero if none.
struct proc*
myproc(void)
{
  push_off();
  struct cpu *c = mycpu();
  struct proc *p = c->proc;
  pop_off();
  return p;
}

int
allocpid()
{
  int pid;
  
  acquire(&pid_lock);
  pid = nextpid;
  nextpid = nextpid + 1;
  release(&pid_lock);

  return pid;
}

// Look in the process table for an UNUSED proc.
// If found, initialize state required to run in the kernel,
// and return with p->lock held.
// If there are no free procs, or a memory allocation fails, return 0.
static struct proc*
allocproc(void)
{
  struct proc *p;

  for(p = proc; p < &proc[NPROC]; p++) {
    acquire(&p->lock);
    if(p->state == UNUSED) {
      goto found;
    } else {
      release(&p->lock);
    }
  }
  return 0;

found:
  p->pid = allocpid();
  p->state = USED;
  sched_initproc(p);

  // Allocate a trapframe page.
  if((p->trapframe = (struct trapframe *)kalloc()) == 0){
    freeproc(p);
    release(&p->lock);
    return 0;
  }

  // An empty user page table.
  p->pagetable = proc_pagetable(p);
  if(p->pagetable == 0){
    freeproc(p);
    release(&p->lock);
    return 0;
  }

  // Set up new context to start executing at forkret,
  // which returns to user space.
  memset(&p->context, 0, sizeof(p->context));
  p->context.ra = (uint64)forkret;
  p->context.sp = p->kstack + PGSIZE;

  return p;
}

// free a proc structure and the data hanging from it,
// including user pages.
// p->lock must be held.
static void
freeproc(struct proc *p)
{
  if(p->trapframe)
    kfree((void*)p->trapframe);
  p->trapframe = 0;
  if(p->pagetable)
    proc_freepagetable(p->pagetable, p->sz);
  p->pagetable = 0;
  p->sz = 0;
  p->pid = 0;
  p->parent = 0;
  p->name[0] = 0;
  p->chan = 0;
  p->killed = 0;
  p->xstate = 0;
  sched_initproc(p);
  p->state = UNUSED;
}

// Give a process the default scheduling parameters and zero its accounting.
// Called from allocproc() and freeproc(), both of which hold p->lock.
void
sched_initproc(struct proc *p)
{
  p->priority = PRIO_DEFAULT;
  p->eprio = PRIO_DEFAULT;
  p->tickets = TICKETS_DEFAULT;
  p->level = 0;                 // new processes enter the top MLFQ queue
  p->quantum_used = 0;
  p->waited = 0;
  p->seq = 0;

  // ticks is read without tickslock on purpose: taking tickslock here would
  // invert the tickslock -> p->lock order that clockintr()'s wakeup() uses.
  // Losing a race costs at most one tick of accuracy.
  p->ctime = ticks;
  p->firstrun = -1;
  p->etime = 0;
  p->rtime = 0;
  p->wtime = 0;
  p->stime = 0;
  p->nsched = 0;

  p->ctime_cyc = r_time();
  p->first_cyc = 0;
  p->ready_cyc = 0;
  p->run_cyc = 0;
  p->wait_cyc = 0;
  p->wake_cyc = 0;
  p->wake_max = 0;
  p->nwake = 0;
  p->woke = 0;
  p->run_start = 0;
  p->lvl_cyc = 0;
  p->allot_done = 0;
  for(int i = 0; i < NMLFQ; i++)
    p->lvl_run[i] = 0;
  p->run_level = 0;
}

// Mark p RUNNABLE and note when, so that the time it then spends waiting for
// a CPU can be measured exactly.  woke says whether it is coming out of
// sleep() (a wakeup) rather than giving up the CPU or being created.
// p->lock must be held.
static void
make_runnable(struct proc *p, int woke)
{
  p->state = RUNNABLE;
  p->ready_cyc = r_time();
  p->woke = woke;
}

// Create a user page table for a given process, with no user memory,
// but with trampoline and trapframe pages.
pagetable_t
proc_pagetable(struct proc *p)
{
  pagetable_t pagetable;

  // An empty page table.
  pagetable = uvmcreate();
  if(pagetable == 0)
    return 0;

  // map the trampoline code (for system call return)
  // at the highest user virtual address.
  // only the supervisor uses it, on the way
  // to/from user space, so not PTE_U.
  if(mappages(pagetable, TRAMPOLINE, PGSIZE,
              (uint64)trampoline, PTE_R | PTE_X) < 0){
    uvmfree(pagetable, 0);
    return 0;
  }

  // map the trapframe page just below the trampoline page, for
  // trampoline.S.
  if(mappages(pagetable, TRAPFRAME, PGSIZE,
              (uint64)(p->trapframe), PTE_R | PTE_W) < 0){
    uvmunmap(pagetable, TRAMPOLINE, 1, 0);
    uvmfree(pagetable, 0);
    return 0;
  }

  return pagetable;
}

// Free a process's page table, and free the
// physical memory it refers to.
void
proc_freepagetable(pagetable_t pagetable, uint64 sz)
{
  uvmunmap(pagetable, TRAMPOLINE, 1, 0);
  uvmunmap(pagetable, TRAPFRAME, 1, 0);
  uvmfree(pagetable, sz);
}

// Set up first user process.
void
userinit(void)
{
  struct proc *p;

  p = allocproc();
  initproc = p;
  
  p->cwd = namei("/");

  make_runnable(p, 0);

  release(&p->lock);
}

// Shrink user memory by n bytes.
// Return 0 on success, -1 on failure.
int
growproc(int n)
{
  uint64 sz;
  struct proc *p = myproc();

  sz = p->sz;
  if(n > 0){
    if((sz = uvmalloc(p->pagetable, sz, sz + n, PTE_W)) == 0) {
      return -1;
    }
  } else if(n < 0){
    sz = uvmdealloc(p->pagetable, sz, sz + n);
  }
  p->sz = sz;
  return 0;
}

// Create a new process, copying the parent.
// Sets up child kernel stack to return as if from fork() system call.
int
kfork(void)
{
  int i, pid;
  struct proc *np;
  struct proc *p = myproc();

  // Allocate process.
  if((np = allocproc()) == 0){
    return -1;
  }

  // Copy user memory from parent to child.
  if(uvmcopy(p->pagetable, np->pagetable, p->sz) < 0){
    freeproc(np);
    release(&np->lock);
    return -1;
  }
  np->sz = p->sz;

  // copy saved user registers.
  *(np->trapframe) = *(p->trapframe);

  // Cause fork to return 0 in the child.
  np->trapframe->a0 = 0;

  // increment reference counts on open file descriptors.
  for(i = 0; i < NOFILE; i++)
    if(p->ofile[i])
      np->ofile[i] = filedup(p->ofile[i]);
  np->cwd = idup(p->cwd);

  safestrcpy(np->name, p->name, sizeof(p->name));

  // A child inherits its parent's priority and tickets, but always starts in
  // the top MLFQ queue with a fresh quantum (set by allocproc()).
  np->priority = p->priority;
  np->eprio = p->priority;
  np->tickets = p->tickets;

  pid = np->pid;

  release(&np->lock);

  acquire(&wait_lock);
  np->parent = p;
  release(&wait_lock);

  acquire(&np->lock);
  make_runnable(np, 0);
  release(&np->lock);

  return pid;
}

// Pass p's abandoned children to init.
// Caller must hold wait_lock.
void
reparent(struct proc *p)
{
  struct proc *pp;

  for(pp = proc; pp < &proc[NPROC]; pp++){
    if(pp->parent == p){
      pp->parent = initproc;
      wakeup(initproc);
    }
  }
}

// Exit the current process.  Does not return.
// An exited process remains in the zombie state
// until its parent calls wait().
void
kexit(int status)
{
  struct proc *p = myproc();

  if(p == initproc)
    panic("init exiting");

  // Close all open files.
  for(int fd = 0; fd < NOFILE; fd++){
    if(p->ofile[fd]){
      struct file *f = p->ofile[fd];
      fileclose(f);
      p->ofile[fd] = 0;
    }
  }

  begin_op();
  iput(p->cwd);
  end_op();
  p->cwd = 0;

  acquire(&wait_lock);

  // Give any children to init.
  reparent(p);

  // Parent might be sleeping in wait().
  wakeup(p->parent);
  
  acquire(&p->lock);

  p->xstate = status;
  p->etime = ticks;
  p->state = ZOMBIE;

  release(&wait_lock);

  // Jump into the scheduler, never to return.
  sched();
  panic("zombie exit");
}

// Wait for a child process to exit and return its pid.
// Return -1 if this process has no children.
int
kwait(uint64 addr)
{
  struct proc *pp;
  int havekids, pid;
  struct proc *p = myproc();

  acquire(&wait_lock);

  for(;;){
    // Scan through table looking for exited children.
    havekids = 0;
    for(pp = proc; pp < &proc[NPROC]; pp++){
      if(pp->parent == p){
        // make sure the child isn't still in exit() or swtch().
        acquire(&pp->lock);

        havekids = 1;
        if(pp->state == ZOMBIE){
          // Found one.
          pid = pp->pid;
          if(addr != 0 && copyout(p->pagetable, addr, (char *)&pp->xstate,
                                  sizeof(pp->xstate)) < 0) {
            release(&pp->lock);
            release(&wait_lock);
            return -1;
          }
          freeproc(pp);
          release(&pp->lock);
          release(&wait_lock);
          return pid;
        }
        release(&pp->lock);
      }
    }

    // No point waiting if we don't have any children.
    if(!havekids || killed(p)){
      release(&wait_lock);
      return -1;
    }
    
    // Wait for a child to exit.
    sleep(p, &wait_lock);  //DOC: wait-sleep
  }
}

// How many ticks the process may run before scheduler() takes the CPU back.
// Only MLFQ uses a quantum longer than one tick; the other policies keep
// xv6's original behaviour of yielding on every timer interrupt.
#if SCHEDULER == SCHED_MLFQ
static int mlfq_quantum[NMLFQ] = { MLFQ_Q0, MLFQ_Q1, MLFQ_Q2 };
#endif

#if !(SCHEDULER == SCHED_MLFQ && MLFQ_STRICT)
static int
quantum(struct proc *p)
{
#if SCHEDULER == SCHED_MLFQ
  return mlfq_quantum[p->level];  // 1, 2, 4 ticks by default
#else
  (void)p;
  return 1;
#endif
}
#endif

#if SCHEDULER == SCHED_MLFQ
// init stays in the top queue.  It reaps every orphan, and every new process
// starts in the top queue, so a burst of forks would otherwise starve a
// demoted init until the next boost while its zombies fill the process
// table and fork() fails (usertests' reparent on three CPUs).
static int
mlfq_demotable(struct proc *p)
{
  return p != initproc;
}
#endif

#if SCHEDULER == SCHED_MLFQ && MLFQ_STRICT
// The CPU time a process may use at its level before it drops a level, in
// cycles of the time counter.
static uint64
allotment(struct proc *p)
{
  return (uint64)mlfq_quantum[p->level] * TICK_CYCLES;
}
#endif

#if SCHEDULER == SCHED_PRIORITY || SCHEDULER == SCHED_MLFQ
// Is a the better candidate than b?  Both are RUNNABLE.  Ties are broken by
// the dispatch stamp, which makes the choice round-robin among equals.
//
// Only a's lock is held: b is the best candidate from an earlier turn of the
// scan and its fields may already be stale.  That costs at most one
// sub-optimal choice, and pickproc() re-checks the winner under its own lock
// before switching to it, so it cannot lead to running a process twice.
static int
better(struct proc *a, struct proc *b)
{
  if(b == 0)
    return 1;
#if SCHEDULER == SCHED_PRIORITY
  if(a->eprio != b->eprio)
    return a->eprio < b->eprio; // 0 is the highest priority
#elif SCHEDULER == SCHED_MLFQ
  if(a->level != b->level)
    return a->level < b->level; // level 0 is the top queue
#endif
  return a->seq < b->seq;
}
#endif

// Choose the next process to run and return it with its lock held, or 0 if
// nothing is RUNNABLE.
//
// The table has to be scanned with one p->lock held at a time, so the winner's
// state may change after its lock is released.  The choice is therefore
// re-checked once the winner's lock is taken again; if it is no longer
// RUNNABLE (another CPU got there first) the scan simply starts over.
static struct proc*
pickproc(struct cpu *c)
{
  struct proc *p, *best;
#if SCHEDULER == SCHED_LOTTERY
  uint64 total, draw, seen;
#endif

  for(;;){
    best = 0;

#if SCHEDULER == SCHED_RR
    // Cyclic scan: resume where this CPU stopped last time.
    for(int i = 0; i < NPROC; i++){
      p = &proc[(c->rr_next + i) % NPROC];
      acquire(&p->lock);
      if(p->state == RUNNABLE)
        best = p;
      release(&p->lock);
      if(best)
        break;
    }
#elif SCHEDULER == SCHED_LOTTERY
    // First pass: count the tickets held by RUNNABLE processes.
    total = 0;
    for(p = proc; p < &proc[NPROC]; p++){
      acquire(&p->lock);
      if(p->state == RUNNABLE)
        total += p->tickets;
      release(&p->lock);
    }
    if(total == 0)
      return 0;

    // Draw a ticket and walk the table again until the running total passes
    // it.  Processes may have come and gone in between, so fall back to the
    // last RUNNABLE process seen.
    draw = randn(total);
    seen = 0;
    for(p = proc; p < &proc[NPROC]; p++){
      acquire(&p->lock);
      if(p->state == RUNNABLE){
        best = p;
        seen += p->tickets;
      }
      release(&p->lock);
      if(seen > draw && best)
        break;
    }
#else
    // Priority and MLFQ: scan the whole table and keep the best candidate.
    for(p = proc; p < &proc[NPROC]; p++){
      acquire(&p->lock);
      if(p->state == RUNNABLE && better(p, best))
        best = p;
      release(&p->lock);
    }
#endif

    if(best == 0)
      return 0;                 // nothing to run

    acquire(&best->lock);
    if(best->state == RUNNABLE){
#if SCHEDULER == SCHED_RR
      c->rr_next = (best - proc + 1) % NPROC;
#endif
      return best;              // committed; the caller releases the lock
    }
    release(&best->lock);
    // The winner changed state while we were not holding its lock.  Some
    // other CPU made progress, so try again.
  }
}

// Run p on this CPU.  p must be RUNNABLE with its lock held; it is still held
// on return.  It is the process's job to release the lock and to reacquire it
// before jumping back to us.
static void
runproc(struct cpu *c, struct proc *p)
{
  uint64 now = r_time(), waited, ran;

  if(p->firstrun < 0){
    p->firstrun = ticks;        // response time: firstrun - ctime
    p->first_cyc = now;
  }
  p->nsched++;
  p->waited = 0;
  p->eprio = p->priority;       // an aging boost lasts only until it runs
  p->quantum_used = 0;
  p->seq = __sync_fetch_and_add(&seq_next, 1);

  // Time spent RUNNABLE, to the time counter's resolution.
  waited = now - p->ready_cyc;
  p->wait_cyc += waited;
  if(p->woke){
    p->wake_cyc += waited;      // wakeup latency, the interactive metric
    if(waited > p->wake_max)
      p->wake_max = waited;
    p->nwake++;
    p->woke = 0;
  }

  p->state = RUNNING;
  p->run_start = now;
  p->run_level = p->level;
  c->proc = p;
  c->switches++;
  swtch(&c->context, &p->context);

  // Process is done running for now.
  // It should have changed its p->state before coming back.
  ran = r_time() - now;
  p->run_cyc += ran;
  // Charge the slice to the level it began at: a boost, or a demotion at a
  // tick under the original rule, may change p->level while it runs.
  p->lvl_run[p->run_level] += ran;
#if SCHEDULER == SCHED_MLFQ && MLFQ_STRICT
  // Charge the time to the current level, whether the process used up its
  // quantum, was preempted, or went to sleep; demote it once it has used
  // the level's whole allotment.  Sleeping just before the quantum runs out
  // therefore no longer keeps a process at the top.  init is never demoted
  // (see mlfq_demotable()).
  p->lvl_cyc += ran;
  if(!mlfq_demotable(p)){
    p->lvl_cyc = 0;
    p->allot_done = 0;
  } else if(p->allot_done || p->lvl_cyc >= allotment(p)){
    if(p->level < NMLFQ - 1)
      p->level++;
    p->lvl_cyc = 0;
    p->allot_done = 0;
  }
#endif
  c->proc = 0;
}

// Per-CPU process scheduler.
// Each CPU calls scheduler() after setting itself up.
// Scheduler never returns.  It loops, doing:
//  - choose a process to run, according to the policy selected at build time.
//  - swtch to start running that process.
//  - eventually that process transfers control
//    via swtch back to the scheduler.
void
scheduler(void)
{
  struct proc *p;
  struct cpu *c = mycpu();
  uint64 t0;

  c->proc = 0;
  for(;;){
    // The most recent process to run may have had interrupts
    // turned off; enable them to avoid a deadlock if all
    // processes are waiting. Then turn them back off
    // to avoid a possible race between an interrupt
    // and wfi.
    intr_on();
    intr_off();

    // Time one scheduling decision with the RISC-V time counter.
    t0 = r_time();
    p = pickproc(c);
    c->cycles += r_time() - t0;
    c->decisions++;

    if(p == 0){
      // nothing to run; stop running on this core until an interrupt.
      asm volatile("wfi");
      continue;
    }

    runproc(c, p);
    release(&p->lock);
  }
}

#if SCHEDULER == SCHED_MLFQ
// Is some process waiting in a queue above level?  Called with no p->lock
// held: taking one while holding the running process's lock could deadlock
// against another CPU doing the same in the opposite order.
static int
waiting_above(int level)
{
  struct proc *p;
  int found = 0;

  for(p = proc; p < &proc[NPROC] && !found; p++){
    acquire(&p->lock);
    if(p->state == RUNNABLE && p->level < level)
      found = 1;
    release(&p->lock);
  }
  return found;
}
#endif

// Charge one timer tick to the process running on this CPU and report whether
// it should give up the CPU, in which case the trap handler yields.  Called
// from the timer-interrupt path with no locks held.
int
sched_tick_proc(void)
{
  struct proc *p = myproc();
  int expired, level;

  if(p == 0)
    return 0;

  acquire(&p->lock);
  p->rtime++;
  p->quantum_used++;
#if SCHEDULER == SCHED_MLFQ && MLFQ_STRICT
  // The allotment is measured in CPU time, not in ticks: time used at this
  // level before this dispatch plus the time since it.  A running process
  // can only be stopped at a tick, so stop it now if running on to the next
  // tick would take it past its allotment; otherwise a process dispatched
  // part-way through a tick would overshoot by almost a whole tick.
  // runproc() charges the time and demotes when the process gives the CPU
  // back.
  if(p->lvl_cyc + (r_time() - p->run_start) + TICK_CYCLES > allotment(p)){
    expired = 1;
    p->allot_done = 1;
  } else {
    expired = 0;
  }
#else
  expired = p->quantum_used >= quantum(p);
#if SCHEDULER == SCHED_MLFQ
  // Used the whole quantum: drop one level.  A process that blocks before
  // its quantum runs out never gets here and so keeps its level.
  if(expired && p->level < NMLFQ - 1 && mlfq_demotable(p))
    p->level++;
#endif
#endif
  level = p->level;
  release(&p->lock);

#if SCHEDULER == SCHED_MLFQ
  // An interactive process that just woke up sits in a queue above this one.
  // Hand the CPU over at this tick boundary instead of making it wait out the
  // rest of a long quantum, which is what keeps response times short.
  if(!expired && level > 0 && waiting_above(level))
    expired = 1;
#else
  (void)level;
#endif

  return expired;
}

// Called once per tick by the CPU that owns the global tick counter, with no
// locks held.  Updates the time every process has spent waiting or sleeping
// and runs the policy's periodic work: aging for priority scheduling and the
// boost back to the top queue for MLFQ.
void
sched_tick_all(void)
{
  struct proc *p;
#if SCHEDULER == SCHED_MLFQ
  int boost = MLFQ_BOOST_TICKS > 0 && (ticks % MLFQ_BOOST_TICKS) == 0;
#endif

  for(p = proc; p < &proc[NPROC]; p++){
    acquire(&p->lock);
    if(p->state == RUNNABLE){
      // Time spent RUNNABLE is time waiting for a CPU.  A RUNNING process is
      // charged by sched_tick_proc() on the CPU that runs it.
      p->wtime++;
      p->waited++;
#if SCHEDULER == SCHED_PRIORITY
      if(AGING_TICKS > 0 && p->waited >= AGING_TICKS && p->eprio > PRIO_HIGH){
        p->eprio--;             // aging: move up one level
        p->waited = 0;
      }
#endif
    } else if(p->state == SLEEPING){
      p->stime++;
    }
#if SCHEDULER == SCHED_MLFQ
    if(boost && p->state != UNUSED){
      p->level = 0;
      p->quantum_used = 0;
      p->lvl_cyc = 0;
      p->allot_done = 0;
    }
#endif
    release(&p->lock);
  }
}

// Switch to scheduler.  Must hold only p->lock
// and have changed proc->state. Saves and restores
// intena because intena is a property of this
// kernel thread, not this CPU. It should
// be proc->intena and proc->noff, but that would
// break in the few places where a lock is held but
// there's no process.
void
sched(void)
{
  int intena;
  struct proc *p = myproc();

  if(!holding(&p->lock))
    panic("sched p->lock");
  if(mycpu()->noff != 1)
    panic("sched locks");
  if(p->state == RUNNING)
    panic("sched RUNNING");
  if(intr_get())
    panic("sched interruptible");

  intena = mycpu()->intena;
  swtch(&p->context, &mycpu()->context);
  mycpu()->intena = intena;
}

// Give up the CPU for one scheduling round.
void
yield(void)
{
  struct proc *p = myproc();
  acquire(&p->lock);
  make_runnable(p, 0);
  sched();
  release(&p->lock);
}

// A fork child's very first scheduling by scheduler()
// will swtch to forkret.
void
forkret(void)
{
  extern char userret[];
  static int first = 1;
  struct proc *p = myproc();

  // Still holding p->lock from scheduler.
  release(&p->lock);

  if (first) {
    // File system initialization must be run in the context of a
    // regular process (e.g., because it calls sleep), and thus cannot
    // be run from main().
    fsinit(ROOTDEV);

    first = 0;
    // ensure other cores see first=0.
    __sync_synchronize();

    // We can invoke kexec() now that file system is initialized.
    // Put the return value (argc) of kexec into a0.
    p->trapframe->a0 = kexec("/init", (char *[]){ "/init", 0 });
    if (p->trapframe->a0 == -1) {
      panic("exec");
    }
  }

  // return to user space, mimicing usertrap()'s return.
  prepare_return();
  uint64 satp = MAKE_SATP(p->pagetable);
  uint64 trampoline_userret = TRAMPOLINE + (userret - trampoline);
  ((void (*)(uint64))trampoline_userret)(satp);
}

// Sleep on channel chan, releasing condition lock lk.
// Re-acquires lk when awakened.
void
sleep(void *chan, struct spinlock *lk)
{
  struct proc *p = myproc();
  
  // Must acquire p->lock in order to
  // change p->state and then call sched.
  // Once we hold p->lock, we can be
  // guaranteed that we won't miss any wakeup
  // (wakeup locks p->lock),
  // so it's okay to release lk.

  acquire(&p->lock);  //DOC: sleeplock1
  release(lk);

  // Go to sleep.
  p->chan = chan;
  p->state = SLEEPING;

  sched();

  // Tidy up.
  p->chan = 0;

  // Reacquire original lock.
  release(&p->lock);
  acquire(lk);
}

// Wake up all processes sleeping on channel chan.
// Caller should hold the condition lock.
void
wakeup(void *chan)
{
  struct proc *p;

  for(p = proc; p < &proc[NPROC]; p++) {
    if(p != myproc()){
      acquire(&p->lock);
      if(p->state == SLEEPING && p->chan == chan) {
        make_runnable(p, 1);
      }
      release(&p->lock);
    }
  }
}

// Kill the process with the given pid.
// The victim won't exit until it tries to return
// to user space (see usertrap() in trap.c).
int
kkill(int pid)
{
  struct proc *p;

  for(p = proc; p < &proc[NPROC]; p++){
    acquire(&p->lock);
    if(p->pid == pid){
      p->killed = 1;
      if(p->state == SLEEPING){
        // Wake process from sleep().
        make_runnable(p, 1);
      }
      release(&p->lock);
      return 0;
    }
    release(&p->lock);
  }
  return -1;
}

void
setkilled(struct proc *p)
{
  acquire(&p->lock);
  p->killed = 1;
  release(&p->lock);
}

int
killed(struct proc *p)
{
  int k;
  
  acquire(&p->lock);
  k = p->killed;
  release(&p->lock);
  return k;
}

// Copy to either a user address, or kernel address,
// depending on usr_dst.
// Returns 0 on success, -1 on error.
int
either_copyout(int user_dst, uint64 dst, void *src, uint64 len)
{
  struct proc *p = myproc();
  if(user_dst){
    return copyout(p->pagetable, dst, src, len);
  } else {
    memmove((char *)dst, src, len);
    return 0;
  }
}

// Copy from either a user address, or kernel address,
// depending on usr_src.
// Returns 0 on success, -1 on error.
int
either_copyin(void *dst, int user_src, uint64 src, uint64 len)
{
  struct proc *p = myproc();
  if(user_src){
    return copyin(p->pagetable, dst, src, len);
  } else {
    memmove(dst, (char*)src, len);
    return 0;
  }
}

// Set the base priority of a process, 0 (highest) to 20 (lowest).
// A pid of 0 means the calling process.  Returns the previous priority,
// or -1 if the priority or the pid is invalid.
int
setpriority(int pid, int priority)
{
  struct proc *p;
  int old;

  if(priority < PRIO_HIGH || priority > PRIO_LOW)
    return -1;
  if(pid == 0)
    pid = myproc()->pid;

  for(p = proc; p < &proc[NPROC]; p++){
    acquire(&p->lock);
    if(p->state != UNUSED && p->pid == pid){
      old = p->priority;
      p->priority = priority;
      p->eprio = priority;      // drop any aging boost
      p->waited = 0;
      release(&p->lock);
      return old;
    }
    release(&p->lock);
  }
  return -1;
}

// Set the number of lottery tickets of a process.  A pid of 0 means the
// calling process.  Returns the previous number of tickets, or -1 on error.
int
settickets(int pid, int tickets)
{
  struct proc *p;
  int old;

  if(tickets < 1 || tickets > TICKETS_MAX)
    return -1;
  if(pid == 0)
    pid = myproc()->pid;

  for(p = proc; p < &proc[NPROC]; p++){
    acquire(&p->lock);
    if(p->state != UNUSED && p->pid == pid){
      old = p->tickets;
      p->tickets = tickets;
      release(&p->lock);
      return old;
    }
    release(&p->lock);
  }
  return -1;
}

// Copy one struct procinfo per live process to the user buffer at addr.
// Returns the number of entries written, or -1 on error.
int
getprocinfo(uint64 addr, int nmax)
{
  struct proc *p;
  struct procinfo pi;
  int n = 0;

  if(nmax <= 0)
    return -1;

  for(p = proc; p < &proc[NPROC] && n < nmax; p++){
    // p->parent is protected by wait_lock, which must be taken before any
    // p->lock; a parent cannot be freed or reparented while we hold it.
    acquire(&wait_lock);
    pi.ppid = p->parent ? p->parent->pid : 0;
    release(&wait_lock);

    acquire(&p->lock);
    if(p->state == UNUSED){
      release(&p->lock);
      continue;
    }
    pi.pid = p->pid;
    pi.state = p->state;
    pi.priority = p->priority;
    pi.eprio = p->eprio;
    pi.tickets = p->tickets;
    pi.level = p->level;
    pi.nsched = p->nsched;
    pi.ctime = p->ctime;
    pi.firstrun = p->firstrun;
    pi.etime = p->etime;
    pi.rtime = p->rtime;
    pi.wtime = p->wtime;
    pi.stime = p->stime;
    pi.ctime_cyc = p->ctime_cyc;
    pi.first_cyc = p->first_cyc;
    // run_cyc is only brought up to date when a process gives up the CPU,
    // so add the slice a RUNNING process -- typically the caller itself --
    // is in the middle of.  Without this a process that reads its own
    // accounting misses its whole current slice, up to four ticks under MLFQ.
    pi.run_cyc = p->run_cyc;
    for(int i = 0; i < NMLFQ; i++)
      pi.lvl_run[i] = p->lvl_run[i];
    if(p->state == RUNNING){
      pi.run_cyc += r_time() - p->run_start;
      pi.lvl_run[p->run_level] += r_time() - p->run_start;
    }
    pi.wait_cyc = p->wait_cyc;
    pi.wake_cyc = p->wake_cyc;
    pi.wake_max = p->wake_max;
    pi.nwake = p->nwake;
    pi.sz = p->sz;
    safestrcpy(pi.name, p->name, sizeof(pi.name));
    release(&p->lock);

    // Copy out with no locks held: copyout() may have to allocate a lazily
    // mapped page of the caller's memory.
    if(copyout(myproc()->pagetable, addr + n * sizeof(pi),
               (char *)&pi, sizeof(pi)) < 0)
      return -1;
    n++;
  }

  return n;
}

// The name of the policy this kernel was built with.
char*
sched_policy_name(void)
{
  static char *names[] = {
  [SCHED_RR]       "RR",
  [SCHED_PRIORITY] "PRIORITY",
  [SCHED_LOTTERY]  "LOTTERY",
  [SCHED_MLFQ]     "MLFQ",
  };

  return names[SCHEDULER];
}

// Report which policy the kernel was built with, its parameters, and the
// scheduling work done so far.  Returns 0, or -1 if the buffer is unreachable.
int
getschedstat(uint64 addr)
{
  struct schedstat st;
  struct proc *p;
  int i;

  memset(&st, 0, sizeof(st));
  st.policy = SCHEDULER;
  safestrcpy(st.name, sched_policy_name(), sizeof(st.name));
  st.boost_ticks = MLFQ_BOOST_TICKS;
  st.aging_ticks = AGING_TICKS;
  st.tick_cycles = TICK_CYCLES;
  st.mlfq_strict = MLFQ_STRICT;
  st.seed = randseed();
  for(i = 0; i < NMLFQ; i++){
#if SCHEDULER == SCHED_MLFQ
    st.quantum[i] = mlfq_quantum[i];
#else
    st.quantum[i] = 1;
#endif
  }
  st.now = r_time();

  for(i = 0; i < NCPU; i++){
    if(cpus[i].decisions == 0)
      continue;                 // this hart never entered the scheduler
    st.ncpu++;
    st.decisions += cpus[i].decisions;
    st.cycles += cpus[i].cycles;
    st.switches += cpus[i].switches;
  }

  st.ticks = ticks;
  for(p = proc; p < &proc[NPROC]; p++){
    acquire(&p->lock);
    if(p->state == RUNNABLE || p->state == RUNNING)
      st.nrunnable++;
    release(&p->lock);
  }

  return copyout(myproc()->pagetable, addr, (char *)&st, sizeof(st));
}

// Print a process listing to console.  For debugging.
// Runs when user types ^P on console.
// No lock to avoid wedging a stuck machine further.
void
procdump(void)
{
  static char *states[] = {
  [UNUSED]    "unused",
  [USED]      "used",
  [SLEEPING]  "sleep ",
  [RUNNABLE]  "runble",
  [RUNNING]   "run   ",
  [ZOMBIE]    "zombie"
  };
  struct proc *p;
  char *state;

  printf("\n");
  // run/wait/sleep are ticks; cpu_ms is the running time measured with the
  // time counter, which tick sampling can miss (see the MLFQ gaming test).
  printf("pid state  prio/e tkts lvl run cpu_ms wait sleep nsch name\n");
  for(p = proc; p < &proc[NPROC]; p++){
    if(p->state == UNUSED)
      continue;
    if(p->state >= 0 && p->state < NELEM(states) && states[p->state])
      state = states[p->state];
    else
      state = "???";
    uint64 run = p->run_cyc;
    if(p->state == RUNNING)
      run += r_time() - p->run_start;
    printf("%d %s %d/%d %d %d %d %d %d %d %d %s", p->pid, state,
           p->priority, p->eprio, p->tickets, p->level, p->rtime,
           (int)(run * 1000 / TIMEBASE_HZ), p->wtime, p->stime, p->nsched,
           p->name);
    printf("\n");
  }
}
