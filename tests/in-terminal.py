"""Run a command in a real terminal and type answers into it, for tests/run.sh only.

Usage: in-terminal.py WAIT_FOR TYPE [WAIT_FOR TYPE ...] -- COMMAND [ARG ...]

WAIT_FOR is text to wait for on the screen. TYPE is what to type then, followed by
Enter, or ^C to press Control-C. Prints what the screen showed, then whether the
terminal still shows what is typed, and exits with the status of the command.
"""
import fcntl
import os
import pty
import select
import subprocess
import sys
import termios
import time

split = sys.argv.index("--")
steps, command = sys.argv[1:split], sys.argv[split + 1:]
steps = list(zip(steps[::2], steps[1::2]))
master, slave = pty.openpty()


def own_terminal():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


child = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave, preexec_fn=own_terminal)
screen, seen, deadline = b"", 0, time.time() + 20
while True:
    finished = child.poll() is not None
    ready, _, _ = select.select([master], [], [], 0.1)
    if ready:
        screen += os.read(master, 65536)
    elif finished:
        break
    if steps and (found := screen.find(steps[0][0].encode(), seen)) >= 0:
        seen = found + len(steps[0][0])
        time.sleep(0.3)  # let the command turn off echo and start to read
        typed = steps.pop(0)[1]
        os.write(master, b"\x03" if typed == "^C" else typed.encode() + b"\n")
    if time.time() > deadline:
        child.kill()
        print("in-terminal.py: gave up after 20 seconds")
        break

print(screen.decode(errors="replace").replace("\r\n", "\n"))
print("typing is", "shown" if termios.tcgetattr(slave)[3] & termios.ECHO else "hidden")
code = child.wait()
sys.exit(code if code >= 0 else 128 - code)
