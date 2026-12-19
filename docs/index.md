# newMonday

A job-search app built on golem. The agent reads every job ad overnight; you read the few that matter; nothing is sent without you. It is the reference application for `golem serve`.

## The three steps

0. **One user on a Mac, over golem's socket.** The Bun server talks to the local golem daemon with `@golem/client`. This step needs a golem checkout beside this repo.
1. **The same app against `golem serve`, over HTTP.** From here the app needs nothing from golem's source tree.
2. **Several users, hosted.**

Today the app is at step 0: the shell, the data, seven screens (Start, Today, Pipeline, Interview prep, Sources, Profile and the application studio), golem's five workflows and three agents, and the feeds (below).

## Where to read next

- [Screens](./screens): the seven screens, the brief, the matches, the night shift, the map and interview prep.
- [Feeds and job sites](./feeds): where the postings come from.
- [Setup and running](./running): install, run, and run over HTTP against `golem serve`.
- [Development](./development): the layout of the repo, measuring prompts, tests, the homepage and credits.
- Reference: [Sources](./sources) and the [test plan](./test-plan).
