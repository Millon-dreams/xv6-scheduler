#include "types.h"
#include "riscv.h"
#include "defs.h"
#include "param.h"
#include "memlayout.h"
#include "spinlock.h"
#include "proc.h"
#include "vm.h"

uint64
sys_exit(void)
{
  int n;
  argint(0, &n);
  kexit(n);
  return 0;  // not reached
}

uint64
sys_getpid(void)
{
  return myproc()->pid;
}

uint64
sys_fork(void)
{
  return kfork();
}

uint64
sys_wait(void)
{
  uint64 p;
  argaddr(0, &p);
  return kwait(p);
}

uint64
sys_sbrk(void)
{
  uint64 addr;
  int t;
  int n;

  argint(0, &n);
  argint(1, &t);
  addr = myproc()->sz;

  if(t == SBRK_EAGER || n < 0) {
    if(growproc(n) < 0) {
      return -1;
    }
  } else {
    // Lazily allocate memory for this process: increase its memory
    // size but don't allocate memory. If the processes uses the
    // memory, vmfault() will allocate it.
    if(addr + n < addr)
      return -1;
    myproc()->sz += n;
  }
  return addr;
}

uint64
sys_pause(void)
{
  int n;
  uint ticks0;

  argint(0, &n);
  if(n < 0)
    n = 0;
  acquire(&tickslock);
  ticks0 = ticks;
  while(ticks - ticks0 < n){
    if(killed(myproc())){
      release(&tickslock);
      return -1;
    }
    sleep(&ticks, &tickslock);
  }
  release(&tickslock);
  return 0;
}

uint64
sys_kill(void)
{
  int pid;

  argint(0, &pid);
  return kkill(pid);
}

// return how many clock tick interrupts have occurred
// since start.
uint64
sys_uptime(void)
{
  uint xticks;

  acquire(&tickslock);
  xticks = ticks;
  release(&tickslock);
  return xticks;
}

// setpriority(pid, priority): 0 is the highest priority, 20 the lowest.
// pid 0 means the calling process.  Returns the previous priority.
uint64
sys_setpriority(void)
{
  int pid, priority;

  argint(0, &pid);
  argint(1, &priority);
  return setpriority(pid, priority);
}

// settickets(pid, n): give a process n lottery tickets.
// pid 0 means the calling process.  Returns the previous ticket count.
uint64
sys_settickets(void)
{
  int pid, n;

  argint(0, &pid);
  argint(1, &n);
  return settickets(pid, n);
}

// getprocinfo(buf, nmax): fill buf with one struct procinfo per live process.
// Returns how many were written.
uint64
sys_getprocinfo(void)
{
  uint64 addr;
  int nmax;

  argaddr(0, &addr);
  argint(1, &nmax);
  return getprocinfo(addr, nmax);
}

// getschedstat(buf): report the policy in use and the scheduling work done.
uint64
sys_getschedstat(void)
{
  uint64 addr;

  argaddr(0, &addr);
  return getschedstat(addr);
}
