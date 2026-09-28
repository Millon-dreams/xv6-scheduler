//
// A small xorshift64* pseudo-random generator.  The kernel has none of its
// own, and lottery scheduling needs one to draw a winning ticket.
//
// There is a single generator for all CPUs; rand_lock protects its state, so
// callers need not hold any other lock.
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
static uint64 seed;

// splitmix64: spreads a seed over all 64 bits.  The raw time-counter value
// differs between boots only in its low bits, and xorshift's first outputs
// for seeds that close together would be correlated.
static uint64
mix(uint64 x)
{
  x += 0x9E3779B97F4A7C15ULL;
  x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ULL;
  x = (x ^ (x >> 27)) * 0x94D049BB133111EBULL;
  return x ^ (x >> 31);
}

void
randinit(void)
{
  initlock(&rand_lock, "rand");
  // Seed from the RISC-V time counter, which depends on how long this boot
  // took to get here, so every boot draws a different sequence.  xorshift
  // must not be seeded with 0.
  seed = r_time();
  state = mix(seed) | 1;
}

// The time-counter value the generator was seeded from.
uint64
randseed(void)
{
  return seed;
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
