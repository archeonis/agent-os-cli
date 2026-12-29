/* BSD/Linux flock on inherited fd 3; lock remains held by parent Node.
 * Only used on macOS, where util-linux flock is not preinstalled. */
#include <sys/file.h>
#include <errno.h>
#include <stdlib.h>
#include <time.h>
int main(int argc, char **argv) {
  if(argc != 2) return 1;
  char *end; long seconds=strtol(argv[1], &end, 10);
  if(*end || seconds<0 || seconds>3600) return 1;
  struct timespec begin, now, delay={0,100000000};
  if(clock_gettime(CLOCK_MONOTONIC, &begin)) return 1;
  for(;;) {
    if(flock(3, LOCK_EX|LOCK_NB)==0) return 0;
    if(errno!=EWOULDBLOCK && errno!=EAGAIN && errno!=EINTR) return 1;
    if(clock_gettime(CLOCK_MONOTONIC, &now)) return 1;
    if(seconds==0 || now.tv_sec-begin.tv_sec>=seconds) return 75;
    nanosleep(&delay,0);
  }
}
