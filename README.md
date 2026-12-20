# Jashn-Mate
 
**From invitation to preparation to destination.**
 
Jashn-Mate is a web app for people with a crowded celebration calendar: weddings with several ceremonies, festival visits, parties and office gift exchanges. It turns invitations into structured events, then helps with the work around each one: the gift, the journey, the reminders and the plan.
 
Built for **Winter Hacks** (WeMakeDevs x AWS Builder Center, Dec 17-20, 2026) by team **WinForDev**.
 
- Demo video: [add YouTube link]
- Live app: [add link, or remove this line]
 
## Who it is for
 
- **Families** juggling several invitations, gifts and visits in one week.
- **Hosts** planning a celebration's venue, food, budget, guests and timings.
- **Friends and teams** running a Secret Santa with budgets, wishlists and a fair name draw.
 
## Features
 
| Area | What it does |
|---|---|
| Landing page and sign-in | Festival-themed hero, countdown to the next fixed-date festival, Google sign-in through Amazon Cognito |
| Dashboard | Next festival, event totals, upcoming events, recent activity, quick actions |
| Invitation reader | Upload a card as an image, PDF or voice note and get an editable draft of every ceremony. Nothing is saved until you confirm it |
| Events | Create, edit and cancel events with venue, time zone, gift requirement and notes. Every save is versioned so concurrent edits never overwrite each other |
| Event plan | Pickup and destination, travel mode, time buffer, budget and attendance status |
| Calendar | Month and week views beside a verified festival catalog for the year |
| Festival plans | One plan per festival per year: activities, shopping list, places, budget and notes |
| Gifts | Per-event gifts tracked from idea to purchased to delivered, with automatic reminders |
| Journey planning | Address search, routes on a map, ordering of the day's events and when to leave for each, plus arrival check-in |
| Reminders | Gift, departure, day-before and day-of alerts; in-app and browser notifications; optional email |
| AI assistant | Discuss a plan, research a question, or prepare a plan as a draft. Changes need Confirm and save |
| Secret Santa | Organiser setup, a name draw that respects exclusions, private wishlists, gift ideas, anonymous questions to your match, reveal and thank-you notes |
| Festival themes | Animated scenes and palettes for Christmas, New Year, Makar Sankranti, Republic Day, Holi, Diwali, Eid and Navratri. Motion turns off for people who ask their device for reduced motion |
 
## Architecture
 
<img width="2400" height="1680" alt="image" src="https://github.com/user-attachments/assets/3a05d888-dbdb-4ffb-aac8-62ac69636650" />
 
## Where AWS is used
 
| Service | Role |
|---|---|
| Amazon Cognito | User pool with Google sign-in; issues the tokens API Gateway checks |
| API Gateway (HTTP API) | 34 JWT-protected workspace routes |
| AWS Lambda | All backend logic: 12 Node.js handlers, plus the Python agent |
| Amazon DynamoDB | Events and workspace tables with streams; a separate agent state table |
| Amazon S3 | Private upload staging for invitations; agent artifacts |
| AWS Step Functions | Invitation-extraction workflow |
| Amazon Textract, Transcribe | Reading text from images and PDFs; transcribing voice notes |
| AWS Secrets Manager | Stores the Groq API key used by the AI calls |
| Amazon Location Service | Address search, routes and map tiles |
| EventBridge Scheduler, SES | Due-reminder checks and optional reminder emails |
| IAM, CloudWatch, CloudFormation/SAM | One least-privilege role per function inside a permissions boundary, logs, infrastructure as code |
| GitHub Actions with OIDC | Backend deployment without stored AWS keys |
 
## Tech stack
 
- **Frontend:** Next.js 16 (App Router), React 19, Tailwind CSS 4, TanStack Query, React Hook Form and Zod, FullCalendar, MapLibre GL, iron-session, Motion. Festival scenes are hand-built with SVG, canvas and CSS.
- **Workspace backend:** Node.js 22 on arm64 Lambda, AWS SDK v3, Zod, Groq for AI (extraction, planning and the assistant), `node:test`.
- **Python agent:** FastAPI, Pydantic, boto3, pypdf, python-docx, pytest.
- **Infrastructure and delivery:** AWS SAM and CloudFormation, GitHub Actions, ESLint, Playwright.
 
## Repository layout
 
```
frontend/         Next.js app (pages, components, session and workspace gateway routes)
backend/          Lambda handlers: events, extraction, planner, festival, gifts,
                  navigation, reminders, profile, assistant, shared code
backend/agent/    Python planning agent (FastAPI)
infrastructure/   SAM application template, deployment bootstrap, template checks
docs/             Architecture, API contract, development guide, deployment runbook
.github/          CI and backend deploy workflow
```
 
More detail is in `docs/architecture.md`, `docs/api-contract.md` and `docs/development-guide.md`.
 
## Run it locally
 
You need Node.js 22 or newer and, for the agent, Python 3.
 
**1. Start the Python agent (optional, for the AI Assistant page)**
 
```bash
cd backend/agent
pip install -r requirements.txt
AGENT_COGNITO_REQUIRED=false AGENT_LOCAL_DEMO=true python3 -m uvicorn app:app --port 8000
```
 
On Windows PowerShell:
 
```powershell
cd backend/agent
$env:AGENT_COGNITO_REQUIRED="false"; $env:AGENT_LOCAL_DEMO="true"
python -m uvicorn app:app --port 8000
```
 
**2. Start the website**
 
Create `frontend/.env.local`:
 
```
NEXT_PUBLIC_LOCAL_WORKSPACE=true
NEXT_PUBLIC_AGENT_URL=http://127.0.0.1:8000
```
 
Then:
 
```bash
cd frontend
npm install
npm run dev
```
 
Open http://localhost:3000/login and sign in with any email and a password. Local demo sign-in works only in a development build with `NEXT_PUBLIC_LOCAL_WORKSPACE=true`, and in this mode your data is kept in the browser.
 
## Tests
 
```bash
cd backend/agent && pytest        # Python agent
cd backend && npm test            # Node.js backend
cd frontend && npm run lint       # frontend lint
```
 
## Deploying the workspace backend
 
The backend is defined in `infrastructure/template.yaml` and deployed by `.github/workflows/deploy-backend.yml` using GitHub OIDC, with no stored AWS keys. It needs a Cognito user pool with Google sign-in and an approved AWS account and region. Setup steps are in `docs/final-deployment-runbook.md`, and `.env.example` files list the variables each part expects. Never commit real keys or `.env.local` files.
 
## Security and data handling
 
- **Tokens never reach the browser.** The Next.js server holds them in encrypted, HTTP-only cookies.
- **Fixed route list.** The gateway forwards only an explicit list of workspace routes and checks the request origin on every write.
- **Ownership from the token.** Lambda handlers take the user's identity from the verified token, never from the request body.
- **Safe concurrent edits.** Version checks and DynamoDB transactions stop two people from silently overwriting each other.
- **AI changes need confirmation.** Extraction and the assistant only produce drafts.
- **Least-privilege access.** Each function has its own IAM role inside a permissions boundary.
 
## Team
 
**WinForDev:** Gunjan Agrawal, Aryan Agarwal, Shalini Sristi.
 
 
