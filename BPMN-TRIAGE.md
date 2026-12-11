# Reporting layout defects of confidential diagrams

`bpmn:triage` checks diagrams on the machine they live on and turns each kind of misleading defect
into a small anonymous diagram that still shows it. It sends nothing anywhere.

## Run it

```sh
git pull
pnpm install --frozen-lockfile
pnpm build:mermaid
npx playwright install chromium      # once; or set CHROME_PATH to an installed Chrome or Edge
pnpm bpmn:triage "path/to/diagrams"
```

It prints its progress, takes up no new case after 30 minutes (`--minutes 60` for longer), and makes
up to 25 cases (`--cases 100` for more). Cases are written as they are found, so a run that is
stopped leaves what it has.

It takes files and folders: `.mmd`, `.mermaid`, and the `bpmn-beta` blocks of `.md` files.

| Folder                     | Holds                                            | Share it?    |
| -------------------------- | ------------------------------------------------ | ------------ |
| `bpmn-triage-out/share/`   | `report.md`, and each case as `.mmd` and `.png`  | after a look |
| `bpmn-triage-out/private/` | which case came from which file, and its picture | no, never    |

## What a case still says

Every letter of a text is one filler letter, every digit a 0, every id a number, and titles, comments and
front matter are left out. A case that holds anything else is not written. What stays is the shape
of a few steps, the types of the elements, and where a defect needs them, the lengths of words.

A defect that only shows with the true text widths is written as an outline: the same few elements,
anonymous as any case, but drawn without the defect. The report says so.

Read `report.md` before you share it, and follow your employer's rules. This repository is public:
do not commit the output to it. Both folders are in `.gitignore`.

A defect you can see that the report does not list is one the checks miss. Describe its shape in
your own words ("a line into the second gateway runs over the first one's label").

## Prompt for a coding agent on that machine

```text
Run the BPMN layout triage in this repository. Follow "Run it" in BPMN-TRIAGE.md, with this
folder of diagrams: <FOLDER>

Rules:
- Do not open, read, quote, edit or copy any file in <FOLDER> or in bpmn-triage-out/private/.
- Do not change any file of this repository. Do not commit or push.
- If a step fails, fix only the environment (Node 22 or newer, pnpm 10, a browser through
  CHROME_PATH), then run it again. If that does not help, stop and show me the error message.

When it is done, show me the last lines the command printed and the contents of
bpmn-triage-out/share/report.md. Do not interpret the cases or propose fixes.
```
