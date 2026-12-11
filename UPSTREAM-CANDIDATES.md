# Upstream candidates

Fixes to shared code (shapes, edges, swimlane layout) made on this branch that should be sent
upstream separately. One line each: commit, area, what was wrong.

- `35c095ef` swimlanes `direction/endpointClip.ts`: an edge given a diamond vertex that faces away from its route (others taken, bottom kept for a caption) turned at the vertex and ran back through the shape; it now leaves by a 12 px stub and turns outside.
- `379dba63` swimlanes `direction/participantLinks.ts`: a message flow to a pool or lane was drawn as a straight run that ignored nodes of its own pool across it, running through a task; it now goes round them.
- `22a8fb2a` swimlanes `direction/materializedGeometry.ts`: the crossing resolver's outer-channel reroutes could leave the pool of both ends (a sequence flow drawn outside its pool to avoid one crossing); candidates are now kept inside that pool.
- `0b475cb8` swimlanes TB (`direction/emptyLanesTb.ts`, `participantLinks.ts`, `materializedGeometry.ts`): in TB a black-box pool or empty lane had zero width and was drawn inside the previous pool's column; it now gets its own column, and message flows to it are orthogonal.
- `47ae8756` swimlanes `direction/labelAnchoring.ts`: flow labels were clamped flush onto lane borders and could sit on bends of their own line; labels are now placed by a search along the whole line, clear of borders, bends, nodes and other labels.
- (no commit; worked around in `36344745`) `createText` draws a wrapped HTML label in a box as wide as the wrapping width, not its longest line, so wrapped captions claim more room than they use.
- `c1b76c92`, `ca29e7f1`, `e6556322` swimlanes `direction/endpointClip.ts` + `direction/vertexPorts.ts`: a diamond's vertex was picked by the direction to the router's first bend (measured from the whole box, caption room included), so a flow starting beside the box took the vertex facing away and looped round its own shape; vertices are now chosen by costing short ways onto the route.
- `41ca7764` swimlanes `anchoredNodes.ts` / `phase4.coordinates.ts`: in TB a node pinned on its host's border sat on the middle of the right side, covering the host's label, with no room kept for its caption; it now sits on the bottom border towards the right, as in LR.
- `4cb8be8c` swimlanes `helpers.ts` (`writeBackToLayoutData`) / `anchoredNodes.ts`: in TB a lane or pool was sized from its nodes only, ignoring the room reserved for pinned artifacts, so data objects and notes were drawn outside their lane; nested parallel association stubs replaced by straight stubs or single L shapes.
- `810ba1c4` swimlanes `direction/vertexPorts.ts`: a flow out of a node pinned on its host's border could start under the host, hidden by it; it now leaves from the node's outer side.
- `a5e04cd3` swimlanes `direction/portSwap.ts`: `portSwapToLShape` could replace a route with an L whose turn sat on the face it leaves, so the line ran down the shape's side and was cropped to its corner.
- `9a9f110d` swimlanes `attachedPlacement.ts`: nodes pinned on a host's border were placed in declaration order at a fixed spot; they are now placed by where their flows go, to avoid crossings.
- (with `scripts/bpmn-lab/`) swimlanes `direction/endpointClip.ts`: a route that only touched the side of a layout box wider than its drawn shape ended in the free space between the two; it is now carried on to the shape.
- (with `scripts/bpmn-lab/`) swimlanes `direction/routeRepair.ts`: the passes could leave a route behind a shape or on the track of an unrelated edge, and a message past a participant ignored the nodes in its way; a last pass routes such edges afresh and leaves the others as they are.
- (with `scripts/bpmn-lab/`) swimlanes `artifactPlacement.ts`: a note or data object pinned beside its element could be left on another shape, as it was only ever moved outward; it now gets the nearest free place in its lane, or the lane grows.
- (with `scripts/bpmn-lab/`) swimlanes `direction/routeRepair.ts` (`pinParticipantEnds`): an end on a pool that a late pass left undoubled was drawn towards the pool's centre, so a message ran at a slant across the shapes in between.
- (with `scripts/bpmn-lab/`) swimlanes `phase3.ordering.ts`: the upward sweep handed the rows above and below to `transposeImprove` the wrong way round, so it counted no crossing and swapped nothing; and the last sweep's order was taken even where an earlier one had fewer crossings. This one affects plain swimlanes too.
- (with `scripts/bpmn-lab/`) swimlanes `lineUpWithFlow.ts` / `phase4.coordinates.ts`: every row was centred in its lane by itself, which put a step off to the side of the one it follows; with `laneLayering: 'branches'` (BPMN) steps now stand in line along the longest way, and the lane grows where needed. Replaces `straightenChains`.
- (with `scripts/bpmn-lab/`) swimlanes `direction/routeRepair.ts`: two edges that cross and run closely side by side are drawn apart, and a message from a participant passes over a caption rather than through a flow.
- (with `scripts/bpmn-lab/`) swimlanes `makeRoom.ts`, `direction/labelRoom.ts`: the label of a flow between two pools had no room kept for it and stayed on its task where its line left none; the gap between the pools now grows to hold such labels, each on or beside its line. `diagrams/bpmn/flowDecorations.ts` no longer moves a label that is at its line and on nothing.
- (with `scripts/bpmn-lab/`) swimlanes `artifactPlacement.ts`: a note moved off a shape could end where its line had to loop round it to reach the bracket, or on a flow; places from which the line is straight or turns once are preferred, a note in its lane is taken off a flow, and room is made at the nearest free line beside the host, not only at the lane's far border.

## Before merging to the main branch

- [ ] `scripts/bpmn-lab/bpmn-lab.spec.ts`, "gives diagrams the parser takes": go down from 3,000 seeds
      to about 300 and drop its 60 s time limit. Keep seed 1230, which once crashed the generator.
