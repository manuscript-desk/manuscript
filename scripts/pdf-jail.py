"""Set resource limits and a wall-clock alarm before executing the server's jailed PDF reader."""

import os
import resource
import signal
import sys

cpu = int(sys.argv[1])
size = int(sys.argv[2])
wall = int(sys.argv[3])
resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
# The server's own wall-clock timeout kills the reader first while the server lives; this alarm is the backstop for a reader left behind by a server that died, and it survives exec and kills with SIGALRM.
signal.signal(signal.SIGALRM, signal.SIG_DFL)
signal.alarm(wall)
os.execvp(sys.argv[4], sys.argv[4:])
