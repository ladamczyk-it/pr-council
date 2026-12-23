# PR Council

Reviews a pull request as a debate between AI roles and publishes one verdict.

## Language

**Role**:
A side in the debate: prosecutor, attorney or judge.
_Avoid_: Agent, persona

**Task**:
The kind of answer asked of a role: claims, evaluation, defense or verdict. The prosecutor has two, the others one each.
_Avoid_: Step, job

**Engine**:
The AI CLI that performs a role's tasks, chosen per role.
_Avoid_: Runner, provider

**Repository tools**:
The only means a role has to look at the code under review: search, list and read, limited to that code.
_Avoid_: File access, CLI tools

**Preflight facts**:
What is known about every changed file before the debate starts: its category, its size, and whether the roles were shown its changes.
_Avoid_: Metadata, stats

**Anchor**:
The place in a pull request a comment is attached to: a range of lines, or a whole file.
_Avoid_: Position, location

**Thread**:
The discussion of one claim, attached to an anchor in the pull request.
_Avoid_: Conversation, discussion

**Marker**:
The hidden note in everything the council posts that says which case, claim and turn it belongs to.
_Avoid_: Tag, signature
