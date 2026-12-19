<p align="center">
  <img src="site/newmonday.svg" alt="newMonday" width="120">
</p>

<h1 align="center">newMonday</h1>

<p align="center">
  <b>A job-search app built on golem.</b><br>
  The agent reads every job ad overnight. You read the few that matter. Nothing is sent without you.
</p>

<p align="center">
  The reference application for <a href="https://github.com/MilanPavel/golem">golem</a>.
  Homepage: <a href="https://newmonday.work/">newmonday.work</a>
</p>

<p align="center">
  <a href="https://github.com/MilanPavel/newmonday/actions/workflows/ci.yml"><img src="https://github.com/MilanPavel/newmonday/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
</p>

<p align="center">
  <img src="docs/img/today.png" alt="Today: the brief golem wrote this morning, the matches, best first, and the map" width="900">
</p>

## Get started

You need [golem](https://github.com/MilanPavel/golem) checked out beside this repo (`@golem/client` is not on npm), with its packages installed, plus [Bun](https://bun.sh), [pnpm](https://pnpm.io) and [just](https://just.systems).

```sh
pnpm install
just run      # build the page, serve it on http://127.0.0.1:4747
```

Then let golem see the app: two lines in `~/.golem/config.toml`, shown in [Setup and running](https://newmonday.work/docs/running). Other commands: `just dev`, `just test`, `just check`.

## Documentation

Everything else is in **[the documentation](https://newmonday.work/docs/)**:

- [Screens](https://newmonday.work/docs/screens): Today, Pipeline, the application studio, Profile, the map and interview prep
- [Feeds and job sites](https://newmonday.work/docs/feeds): where the postings come from
- [Setup and running](https://newmonday.work/docs/running): install, run, and run over HTTP against `golem serve`
- [Development](https://newmonday.work/docs/development): the layout, measuring a prompt, tests and the homepage
- [Sources](https://newmonday.work/docs/sources) and [the test plan](https://newmonday.work/docs/test-plan)

## Credits

Built on [golem](https://github.com/MilanPavel/golem) and its client, `@golem/client`. Place names come from [GeoNames](https://www.geonames.org/) (CC BY 4.0). The homepage coastline comes from [Natural Earth](https://www.naturalearthdata.com/) (public domain). Job postings belong to their feeds, and the app links every posting back to its source. The fonts Geist Mono and Inter Tight are under the SIL Open Font License. [Full credits](https://newmonday.work/docs/development#credits).
