# Roles read code only through our own server

The code under review is untrusted, and agy 1.6.2 runs hooks and MCP servers from the directory it starts in, even with every tool denied. It also has no search tool besides the shell. So both CLIs start in an empty directory with their own file and shell tools off, and reach the clone only through a small MCP server we wrote, which offers search, listing and reading inside that clone.

## Considered Options

- **Each CLI's own tools:** works for Claude, but agy would need shell access to search.
- **agy with a read rule and a file list in the prompt:** no search, and the list outgrows agy's 128 KiB prompt limit in large repositories.
