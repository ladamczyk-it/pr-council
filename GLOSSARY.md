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
