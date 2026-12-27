# Feature Specification: Puzzle Task Panel

**Feature Branch**: `005-puzzle-task-panel`

**Created**: 2026-12-27

**Status**: Draft

**Input**: User description: "As a student, when I open a puzzle I want to see the territory and a story and explanation of the hamster's challenge and which programming technique to use (e.g. create a function, go forward until the hamster hits a wall). The .ham file that is opened today is the solution; it must not open from the beginning but a student may look at it. The explanation is formatted as Markdown, German, shown inside the simulator. Solution read-only. Hints later."

## User Scenarios & Testing *(mandatory)*

Today a puzzle opens as a finished program next to its terrain. The student sees the answer but not
the question. This feature turns each puzzle into a task: the simulator shows the territory and,
above it, a German text with the story, the challenge and the technique to use. The student gets an
empty program to fill in and can look at the solution on request.

### User Story 1 - See the challenge in the simulator (Priority: P1)

A student opens a puzzle. The simulator opens with the puzzle's territory, and a task panel above
the territory shows a title, the story, the challenge and the technique to use, formatted
(headings, bold text, lists, code).

**Why this priority**: This is the core of the request. Without it the puzzle has no question.

**Independent Test**: Open any puzzle and read the task panel next to the territory without opening
any other file.

**Acceptance Scenarios**:

1. **Given** a puzzle with a task text, **When** the student opens it, **Then** the simulator shows
   the territory and a task panel with the formatted text.
2. **Given** the task panel is shown, **When** the student collapses it, **Then** only its title
   bar remains and the territory gets the space; expanding restores it.
3. **Given** a task text with a code block or list, **When** it is shown, **Then** it is rendered
   as such and no markup of the text can run a script or load anything.
4. **Given** the simulator is already open on another puzzle, **When** the student opens the next
   one, **Then** the panel switches to the new task and the new territory.

### User Story 2 - Start from an empty program (Priority: P1)

The program that opens in the editor is an empty starter, not the solution. The student writes the
program, runs it in the simulator and marks the puzzle done as before.

**Why this priority**: Showing the solution first defeats the purpose of a puzzle.

**Independent Test**: Open a puzzle and confirm the editor shows only an empty `main`, then run it
and see the hamster stay still.

**Acceptance Scenarios**:

1. **Given** a puzzle, **When** it is opened, **Then** the editor shows its starter program and the
   solution is not opened anywhere.
2. **Given** the starter was copied earlier and the student has edited it, **When** the puzzle is
   opened again, **Then** the existing file is never overwritten without asking (as today).
3. **Given** the puzzle is open, **When** the student marks it done, goes to the next puzzle, or
   resets progress, **Then** these work as they do today.

### User Story 3 - Look at the solution on request (Priority: P2)

A student who is stuck chooses **Hamster: Show Solution** (command, editor title button or a button
in the task panel). After a confirmation the solution opens beside their program, read-only.

**Why this priority**: Students must be able to compare, but only deliberately.

**Independent Test**: In a puzzle, click the button, confirm, and see the solution that cannot be
edited; decline and see nothing open.

**Acceptance Scenarios**:

1. **Given** an open puzzle, **When** the student asks for the solution and confirms, **Then** the
   solution opens beside the editor and cannot be edited or saved over the student's file.
2. **Given** the confirmation, **When** the student declines, **Then** nothing opens.
3. **Given** the solution was shown, **When** the student looks at the puzzle list or progress,
   **Then** the puzzle is not marked done by that.
4. **Given** the solution is open, **When** it is run in the simulator, **Then** nothing breaks;
   the solution may be run like any program but is never written to the workspace.

### User Story 4 - The panel follows the student's file (Priority: P2)

The task panel shows the task of the puzzle whose program is in the active editor. When the active
program is not a puzzle, the panel is hidden and the simulator looks as it does today.

**Why this priority**: The simulator is also used for the student's own programs and must not show
a stale task.

**Independent Test**: Open a puzzle, then a non-puzzle `.ham` file, then the puzzle again.

**Acceptance Scenarios**:

1. **Given** a puzzle is active, **When** the student switches to a non-puzzle `.ham` file,
   **Then** the panel is hidden.
2. **Given** the panel is hidden, **When** the student returns to the puzzle's program, **Then**
   its task shows again.
3. **Given** the simulator is opened later (not from a puzzle) with a puzzle program active,
   **Then** the task shows.

### Edge Cases

- A puzzle has no task text: it opens without a panel, and the pack test fails for the shipped pack.
- The task text is empty or has no heading: the puzzle's name is the panel title.
- Progress made before this change stays valid (progress is keyed by puzzle id). Files copied by the
  previous version, which hold the solution, still count as that puzzle; the panel shows for them.
- A puzzle has no solution: no solution button or command is offered for it.
- Very long task text: the panel scrolls inside a limited height; the territory stays visible.
- Dark, light and high-contrast themes: the panel uses the theme's colours.
- The web extension host: everything works without a network.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every puzzle MUST consist of a German task text in Markdown, a starter program, a
  solution program and optionally a terrain and further class sources.
- **FR-002**: Opening a puzzle MUST copy its starter program, terrain and class sources into the
  workspace, MUST NOT copy the task text or the solution, and MUST open only the starter program.
- **FR-003**: The simulator MUST show a task panel with the formatted task text of the puzzle whose
  program is in the active editor, above the territory.
- **FR-004**: The panel MUST render at least headings, paragraphs, bold, italic, inline code, code
  blocks and bullet and numbered lists, and MUST NOT execute or load anything from the text.
- **FR-005**: The panel MUST be collapsible, scroll when long, and follow the editor theme.
- **FR-006**: The panel MUST be hidden when the active program is not a puzzle.
- **FR-007**: Users MUST be able to open the solution read-only beside their program after a
  confirmation, by command, editor title button and a button in the panel.
- **FR-008**: Showing the solution MUST NOT change progress and MUST NOT write any file.
- **FR-009**: The existing rules MUST stay: never overwrite a file without asking, progress keyed by
  puzzle id and stored locally, next puzzle across levels, mark done, reset.
- **FR-010**: The task texts and panel labels MUST be in German; command titles stay as they are.
- **FR-011**: All 7 shipped puzzles MUST have a task text, a starter program and a solution that
  passes the language diagnostics.

### Key Entities

- **Puzzle**: id, name, level, task text, starter program, solution program, terrain, class sources.
- **Task**: the title and formatted body shown in the panel for the active puzzle.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: After opening a puzzle, a student sees the territory and the complete task text
  without opening any further file or panel.
- **SC-002**: In 100% of puzzle openings the editor shows the starter program and never the solution.
- **SC-003**: A student can reach the solution in at most 2 clicks, always after a confirmation.
- **SC-004**: Task text markup never runs a script: a text containing script markup is shown as
  inert text in 100% of cases.
- **SC-005**: Switching between a puzzle and a non-puzzle program updates the panel within one second.

## Assumptions

- The task texts for the 7 existing puzzles are drafted from the comments in their programs and
  reviewed by the maintainer; the maintainer owns the content.
- Hints, step-by-step help and automatic solved-checks are a later feature.
- Puzzle ids stay as they are, so progress is kept. Names and level titles may be reworded by the
  maintainer later without code changes.
- The task text is shipped in the extension and not editable by students.
