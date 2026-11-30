# Portfolio routes for Under the Floor

Use this list when choosing the optional second exit on the 404 map. **Home** always goes to `/` on the site serving the game. For the standalone hackathon entry, a portfolio exit uses its full production URL. Once the game lives on the portfolio, the same exit can use its relative path.

**The Work example:** A visitor types `/wrok`. The portfolio labels its featured-projects section **Work** and links to `/#projects`. Offer that destination alongside Home. The separate `/projects` page is the full project directory. The example `/work` in the [concept art](docs/under-the-floor.md) returns HTTP 404 on the live portfolio.

## Public destinations

All 14 URLs below returned HTTP 200 on 30 November 2026. The primary host is [junaidahamed.runs-on.dev](https://junaidahamed.runs-on.dev/).

| Destination | Portfolio URL | What opens |
| --- | --- | --- |
| Home | [/](https://junaidahamed.runs-on.dev/) | One-page portfolio |
| Garage | [/garage](https://junaidahamed.runs-on.dev/garage) | Interactive 3D garage |
| Dashboard | [/dashboard](https://junaidahamed.runs-on.dev/dashboard) | Alternate portfolio navigation |
| About me | [/about-me](https://junaidahamed.runs-on.dev/about-me) | Biography and open-source contributions |
| Projects | [/projects](https://junaidahamed.runs-on.dev/projects) | Full project directory |
| Experience | [/experience](https://junaidahamed.runs-on.dev/experience) | Work experience |
| Education | [/education](https://junaidahamed.runs-on.dev/education) | Education history |
| Skills | [/skills](https://junaidahamed.runs-on.dev/skills) | Technical skills |
| Achievements | [/achievements](https://junaidahamed.runs-on.dev/achievements) | Achievements and competition results |
| Contact | [/contact](https://junaidahamed.runs-on.dev/contact) | Contact page |
| Résumé | [/resume](https://junaidahamed.runs-on.dev/resume) | PDF, served from `/assets/Resume.pdf` |
| GitHub | [/github](https://junaidahamed.runs-on.dev/github) | Portfolio-hosted GitHub notice and outbound links |
| Secret | [/secret](https://junaidahamed.runs-on.dev/secret) | Public entrance to the code-gated playlist |
| TypeShift | [/typeshift](https://junaidahamed.runs-on.dev/typeshift) | TypeShift app, proxied through the portfolio |

The Garage export also serves `/garage/index.html` directly, and the résumé file serves `/assets/Resume.pdf` directly. Use their short URLs above for exits. The `/github?repository=DrainTracer` form customizes the outbound link on the same GitHub notice. The TypeShift rule forwards `/typeshift/:path*` to the corresponding path on `typeshiftt.vercel.app`. The live check covered the TypeShift landing page.

## Homepage deep links

These open a section, project or dialog inside the homepage. Use them when a visitor's input names the content more precisely than a standalone page does. For example, **Work** goes to the featured section and **DrainTracer** goes straight to its entry.

| Label | Public link |
| --- | --- |
| Opening | [/#hero](https://junaidahamed.runs-on.dev/#hero) |
| About | [/#about](https://junaidahamed.runs-on.dev/#about) |
| Explore Garage and Dashboard | [/#destinations](https://junaidahamed.runs-on.dev/#destinations) |
| Work | [/#projects](https://junaidahamed.runs-on.dev/#projects) |
| Retrospective | [/#experience](https://junaidahamed.runs-on.dev/#experience) |
| Victories | [/#competitions](https://junaidahamed.runs-on.dev/#competitions) |
| Get in touch | [/#contact](https://junaidahamed.runs-on.dev/#contact) |
| Merged PRs directory | [/#merged-prs](https://junaidahamed.runs-on.dev/#merged-prs) |
| DrainTracer | [/#work-draintracer](https://junaidahamed.runs-on.dev/#work-draintracer) |
| Modif.in | [/#work-modif](https://junaidahamed.runs-on.dev/#work-modif) |
| Outrun Your Soul | [/#work-outrun-your-soul](https://junaidahamed.runs-on.dev/#work-outrun-your-soul) |
| Chowk | [/#work-chowk](https://junaidahamed.runs-on.dev/#work-chowk) |
| Axiom | [/#work-axiom](https://junaidahamed.runs-on.dev/#work-axiom) |
| CargoMind | [/#work-cargomind](https://junaidahamed.runs-on.dev/#work-cargomind) |

The homepage also supports [/#top](https://junaidahamed.runs-on.dev/#top) for back-to-top and [/#main](https://junaidahamed.runs-on.dev/#main) for skip-to-content. Its contributions script replaces the older [/#opened-prs](https://junaidahamed.runs-on.dev/#opened-prs) fragment with `/#merged-prs` in the browser. All 17 fragment IDs were present in the live homepage HTML.

## Permanent redirects

These are useful spellings to recognize. If the visitor mistypes an old URL, offer its current destination. Each of the 15 legacy paths below returned HTTP 308 with the listed destination in its `Location` header.

| Legacy path | Current destination |
| --- | --- |
| `/index.html` | `/` |
| `/dashboard-index.html` | `/dashboard` |
| `/github-notice.html` | `/github` |
| `/about-me/about-me-homepage.html` | `/about-me` |
| `/projects/projects-homepage.html` | `/projects` |
| `/experience/experience-homepage.html` | `/experience` |
| `/education/education-homepage.html` | `/education` |
| `/skills/skills-homepage.html` | `/skills` |
| `/achievements/achievements-homepage.html` | `/achievements` |
| `/contact/contact-homepage.html` | `/contact` |
| `/secret/secret-homepage.html` | `/secret` |
| `/certifications` | `/achievements` |
| `/certifications/other-certifs` | `/achievements` |
| `/certifications/certifications-homepage.html` | `/achievements` |
| `/certifications/other-certifs/other-certifications.html` | `/achievements` |

The alternate host `junaidahamed.vercel.app` also issued a 308 to the primary host, preserving the path in both checks (`/` and `/projects`).

## Scope and source

Offer at most one matched destination alongside Home. Prefer the current URL for a legacy name. If there is no convincing match, offer Home alone. The portfolio footer intentionally links to `/404`, which returns HTTP 404. API handlers, scripts, media, archived material and external project or social links are outside the exit list.

The inventory reflects portfolio revision `a86c887793ff8783aec9e4c3f74b26c172bfb59e`. Routing comes from [vercel.json](https://github.com/JunaidAhamed-7777/portfolio/blob/a86c887793ff8783aec9e4c3f74b26c172bfb59e/vercel.json). Section and project links come from the [homepage](https://github.com/JunaidAhamed-7777/portfolio/blob/a86c887793ff8783aec9e4c3f74b26c172bfb59e/index.html), [chapter navigation](https://github.com/JunaidAhamed-7777/portfolio/blob/a86c887793ff8783aec9e4c3f74b26c172bfb59e/scripts/landing-navigation.js), [project viewer](https://github.com/JunaidAhamed-7777/portfolio/blob/a86c887793ff8783aec9e4c3f74b26c172bfb59e/scripts/work-index.js) and [contributions directory](https://github.com/JunaidAhamed-7777/portfolio/blob/a86c887793ff8783aec9e4c3f74b26c172bfb59e/scripts/contributions-directory.js).
