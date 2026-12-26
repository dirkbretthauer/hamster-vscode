# Feature Specification: Bundled Example Exercises

**Feature Branch**: `004-bundled-example-exercises`

**Created**: 2026-12-26

**Status**: Draft

**Input**: User description: "The example programs ('beispielprogramme') should ship with the extension, divided into difficulty levels like puzzles on online chess platforms: start at level 1, and when done, load the next exercise. First step: a Walkthrough, a 'Hamster: Open Example' Quick Pick, copy-to-workspace, a 'Next example' command with a status bar item, and local progress with a manual 'Mark as done' button. Keep the original example names. This is the foundation for a later 'Hamster Academy' sidebar."

## User Scenarios & Testing *(mandatory)*

Today a new user has to find and download the Hamster example programs separately before the
simulator is any use. This feature ships them inside the extension, grouped into levels, so a
learner can go from installing the extension to running a first program in a few clicks and then
work through the levels in order. There is no automatic check that an exercise is solved: the
learner says so with a "Mark as done" button. Progress stays on the learner's machine.

### User Story 1 - Open an example and run it (Priority: P1)

A user opens the command palette, runs **Hamster: Open Example…**, and sees all bundled examples
grouped by level. They pick one. The program and its terrain are copied into their workspace, the
program opens in the editor, and the simulator opens with the terrain loaded, ready to run.

**Why this priority**: This alone solves the reported problem (the examples are not available
after installing the extension) and is the base every other story builds on.

**Independent Test**: Install the extension in a clean VS Code with an empty folder open, run
**Hamster: Open Example…**, pick any example, and press Run in the simulator. Delivers a working
example with no download.

**Acceptance Scenarios**:

1. **Given** the extension is installed and a folder is open, **When** the user runs
   **Hamster: Open Example…**, **Then** a list appears with one separator per level, in level
   order, and the examples of each level in their defined order, each showing its original name.
2. **Given** the list is open, **When** the user picks an example, **Then** its program (and
   terrain, if it has one) is copied into the workspace, the program opens in the editor, and the
   simulator opens with the matching terrain.
3. **Given** the example was already copied into the workspace earlier, **When** the user picks
   it again, **Then** the user's existing file is not overwritten without asking; the user can
   choose to open the existing copy, overwrite it, or cancel.
4. **Given** no folder is open, **When** the user picks an example, **Then** the user is asked
   to choose a destination folder, and cancelling copies nothing.

---

### User Story 2 - Follow the levels with "Next example" (Priority: P1)

After finishing an exercise the learner presses **Mark as done**, then **Next example**. The next
exercise in the level order opens the same way as in Story 1. A status bar item shows where the
learner is, for example `Hamster · Level 1 · 3/8`, and clicking it opens the next exercise.

**Why this priority**: This turns a pile of examples into the "start at level 1 and move on"
experience the user asked for.

**Independent Test**: Open the first example, mark it done, run **Hamster: Next Example**, and
confirm the second example opens and the status bar shows the new position.

**Acceptance Scenarios**:

1. **Given** the user has not started, **When** they run **Hamster: Next Example**, **Then** the
   first exercise of level 1 opens.
2. **Given** the current exercise is the last of its level, **When** the user runs
   **Hamster: Next Example**, **Then** the first exercise of the next level opens and the status
   bar shows the new level.
3. **Given** the current exercise is the very last one, **When** the user runs
   **Hamster: Next Example**, **Then** a message says all examples are complete and offers to
   open the list.
4. **Given** an exercise is open, **When** the user presses **Mark as done**, **Then** it is
   recorded as done, the status bar count increases, and the editor offers **Next example**.
5. **Given** an exercise was marked done, **When** the user marks it done again or revokes it
   (**Mark as not done**), **Then** the state toggles without error and the count stays correct.

---

### User Story 3 - Get started from a Walkthrough (Priority: P2)

On first install, VS Code's "Get Started" page lists a **Hamster** walkthrough with steps such
as: open your first example, run it in the simulator, mark it done, continue with the next
level. Each step has a button that runs the matching command.

**Why this priority**: It is how a brand-new user discovers the examples, but the commands work
without it.

**Independent Test**: Open the Get Started page on a fresh install, click the first step's button,
and confirm level 1's first example opens.

**Acceptance Scenarios**:

1. **Given** a fresh install, **When** the user opens the Get Started page, **Then** a Hamster
   walkthrough is listed.
2. **Given** the walkthrough is open, **When** the user clicks a step's button, **Then** the
   matching command runs (open the first example, run it, mark done, next example).

---

### User Story 4 - See and keep my progress (Priority: P2)

The Quick Pick marks finished exercises with a check mark and shows the learner's current
position. Closing and reopening VS Code keeps the progress. The learner can reset progress.

**Why this priority**: Progress makes the levels feel like a path rather than a list, and it is
the data the later sidebar will display.

**Independent Test**: Mark two examples done, restart VS Code, open **Hamster: Open Example…**,
and confirm both show a check mark and the status bar count is unchanged.

**Acceptance Scenarios**:

1. **Given** two examples are marked done, **When** VS Code is restarted, **Then** the list
   still shows them as done and the status bar shows the same count.
2. **Given** progress exists, **When** the user runs **Hamster: Reset Example Progress** and
   confirms, **Then** all examples show as not done and the status bar shows the start position.
3. **Given** progress exists, **When** the user opens a different example from the list than the
   next one, **Then** that example becomes the current position, and **Next example** continues
   after it.

---

### Edge Cases

- A copied file has been edited by the user and they open the same example again: it must never
  be overwritten silently (Story 1, scenario 3).
- The workspace has a file with the same name that is not from the extension: the same
  overwrite question applies.
- The extension is updated and the bundled set changes (examples added, reordered or removed):
  progress for examples that still exist is kept; progress for removed examples is ignored and
  does not count toward the total.
- An example has no terrain file: only the program is copied and the simulator opens with its
  default terrain.
- The extension runs in the Web Extension Host (browser): the examples can still be listed,
  copied and opened.
- The status bar item is only visible once the user has opened or marked at least one example, so
  users who never use the examples are not shown it.
- **Mark as done** is used when no bundled example is open: the command says that no example is
  active instead of failing silently.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The extension MUST ship every bundled example program together with its terrain
  file (when the example has one), with no download or setup required after installing.
- **FR-002**: Every bundled example MUST belong to exactly one level and have a fixed position
  within it. The levels and their order are defined by one list that ships with the extension.
- **FR-003**: Each bundled example MUST keep the name of the original example program.
- **FR-004**: Users MUST be able to list all bundled examples, grouped by level in level order,
  through a command named **Hamster: Open Example…**.
- **FR-005**: Choosing an example MUST copy its program and terrain into the user's workspace
  (or a folder they choose), open the program in the editor, and open the simulator with the
  copy of the terrain.
- **FR-006**: The extension MUST NOT overwrite an existing file in the destination without the
  user's explicit confirmation.
- **FR-007**: The copied files MUST keep the program/terrain pairing rule (same base name, same
  folder) so the simulator picks up the terrain as it does for any other program.
- **FR-008**: Users MUST be able to open the next exercise in order through a command named
  **Hamster: Next Example**, which crosses level boundaries and handles the last exercise.
- **FR-009**: Users MUST be able to mark the active example as done, and undo that, through
  commands (**Hamster: Mark Example as Done** / **Mark Example as Not Done**) and a button shown
  in the editor title while a bundled example is open.
- **FR-010**: The extension MUST remember which examples are done, and the learner's current
  position, between VS Code sessions on the same machine. Progress MUST NOT be sent anywhere.
- **FR-011**: A status bar item MUST show the current level and how many exercises of it are
  done, and clicking it MUST run **Hamster: Next Example**.
- **FR-012**: The list MUST mark finished examples and show the current position.
- **FR-013**: Users MUST be able to reset all progress after confirming (**Hamster: Reset
  Example Progress**).
- **FR-014**: The extension MUST contribute a "Get Started" walkthrough whose steps run the
  commands above.
- **FR-015**: The feature MUST work without a network connection and in both the desktop and the
  web extension host.
- **FR-016**: Progress MUST be keyed by each example's stable identifier, not by its position, so
  reordering or adding examples in a later version does not lose progress.
- **FR-017**: The data the list, the status bar and the commands use (levels, examples, order,
  done state, current position) MUST be available from one place that a later sidebar view can
  reuse without changing how progress is stored.

### Key Entities *(include if feature involves data)*

- **Level**: A named group of examples with a position (Level 1, Level 2, …).
- **Example**: One bundled exercise: a stable identifier, its original name, its level, its
  position within the level, a program file and an optional terrain file.
- **Progress**: The learner's local record: the set of examples marked done and the current
  example. Belongs to one machine and one VS Code profile.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After installing the extension, a new user can open and run their first example in
  under 1 minute and at most 3 clicks or commands.
- **SC-002**: A learner can go from one finished exercise to the next one open and ready to run
  in a single command or click.
- **SC-003**: 100% of the example programs that exist in the original Hamster Simulator set are
  available after install, in the listed order, with their original names.
- **SC-004**: After restarting VS Code, 100% of done marks and the current position are
  unchanged.
- **SC-005**: Opening an example never changes or deletes a file the user already had in their
  workspace without an explicit confirmation.

## Assumptions

- The example programs and terrains come from the maintainer's copy of the original set. Which
  example goes into which level, and in what order, is decided by the maintainer. This spec
  defines the mechanism, not the curriculum.
- The original names are kept for now; renaming or rewriting them into a new curriculum is a
  later change that only edits the list that defines the levels.
- "Solved" is declared by the learner. There is no automatic goal check, no hints and no locking
  of levels in this feature.
- Progress is stored locally only. Synchronising it between machines is out of scope; if the
  user has settings sync enabled, whatever VS Code syncs on its own is acceptable.
- A planned **Hamster Academy** sidebar (a level tree with the task text, hints and automatic
  solved-checks) is out of scope here. It reads the same level list and progress (FR-017).
- Task descriptions and hints are not part of this feature. If an original example has an
  explanatory comment in its program, it is kept as is.
- Examples keep working under the language rules the extension already supports; examples that
  need unsupported language features are reported to the maintainer rather than changed.
