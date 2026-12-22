### Fixed

- **A review whose `syntaxErrors` reply is not an array routes to `editor`.** The reviewer is asked for an array, empty when there are none. A reply in any other shape, such as `"syntaxErrors": "Unclosed code fence"`, was read as no errors, so a review that had just reported one could still record `auto-merge`. It now adds the reason `syntaxErrors payload missing or malformed (fail-closed)`, as a malformed `findings` reply already did, and the run log shows what was received.
