//
// A small xorshift64* pseudo-random generator.  The kernel has none of its
// own, and lottery scheduling needs one to draw a winning ticket.
//
#include "types.h"
#include "param.h"
#include "memlayout.h"
#include "riscv.h"
#include "spinlock.h"
#include "proc.h"
#include "defs.h"

static struct spinlock rand_lock;
static uint64 state;

void
randinit(void)
{
  initlock(&rand_lock, "rand");
  // r_time() is the RISC-V time counter; it is never 0 by the time the
  // kernel gets here, and xorshift must not be seeded with 0.
  state = r_time() | 1;
}

// Return a uniformly distributed 64-bit value.
uint64
rand64(void)
{
  uint64 x;

  acquire(&rand_lock);
  x = state;
  x ^= x >> 12;
  x ^= x << 25;
  x ^= x >> 27;
  state = x;
  release(&rand_lock);

  return x * 0x2545F4914F6CDD1DULL;
}

// Return a value in [0, n).  n must be positive.
uint64
randn(uint64 n)
{
  return rand64() % n;
}
