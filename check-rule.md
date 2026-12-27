## Project check

The project check is switched on. When a task changed files in a git project, do this after your last edit and before the HAND-OFF note.

Run this command once. Put the task in a few plain words between the single quotes, with no quote marks inside:

    "$GREEN_CODE_HOME/green-code" check --max-seconds 60 'the task'

It shows your change to the rest of the project and prints up to three lines from other files that the change breaks or that have to change with it. It can take two minutes.

- Open the file of each line it prints and decide. Fix what is real. What is not, leave, and say why under Not done.
- If you fixed something, run the command one more time and stop there.
- Copy the line that starts with PROJECT CHECK under Verified, as it was printed.
- If the command fails or is cut off, say so under Not done and finish the task.
