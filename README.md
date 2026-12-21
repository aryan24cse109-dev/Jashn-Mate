<div align="center">

# Jashn Mate

**Plan smarter. Celebrate better.**

An AI-powered celebration and event management platform that brings invitations, plans, gifts, travel and reminders into one workspace.

Built for **AWS Winter Hacks 2026** (WeMakeDevs × AWS Builder Center) by team **WinForDev**

![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=000)
![Node.js](https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=fff)
![AWS SAM](https://img.shields.io/badge/AWS-SAM-FF9900)

[Live application](https://jashn-mate.amplify.app) · [Demo video](https://youtu.be/qI5YbgKOCJQ?si=FcIYbwlffO9bPhnW) · [Architecture](#technical-architecture) · [Local setup](#installation-and-configuration)

![Jashn Mate dashboard with the Christmas theme](docs/images/dashboard.png)

</div>

## The problem

A busy celebration calendar involves much more than dates.

- Invitations arrive as images, PDFs and voice messages, and their details often have to be retyped.
- Schedules, gift budgets, purchases, routes and reminders tend to live in separate apps.
- Calendars are built mainly around schedules and reminders.
- General AI assistants give useful advice, but turning it into tracked records can take extra manual steps or setup.
- Attending several events in a day means working out distances, departure times and clashes.
- The same information gets entered again and again.

The gap is not that existing tools lack these abilities. It is that they are rarely connected into one workflow designed around celebrations.

## Our solution

Jashn Mate is neither just a calendar nor just a chatbot. It follows a celebration from start to finish: read the invitation, confirm the event, plan it, choose a gift, set reminders and travel there. Plans you confirm are saved as application records, so you don't have to copy them elsewhere.

It is designed for families juggling several invitations, hosts managing venue, food, budget and guests, and friends or teams celebrating together.

| Capability | Conventional calendar workflow | Standalone AI workflow | Jashn Mate |
|---|---|---|---|
| Events from images, PDFs or voice | Varies by product; often manual | Can extract details; saving them may need an integration | Extracts an editable draft, saved after confirmation |
| Personalized planning | Limited or through add-ons | Strong for open-ended advice | Advice tied to your saved events |
| Persistent event context | Stores event details | Depends on memory and connected tools | Events, plans and conversations kept per account |
| Saving a plan | Usually entered by the user | Depends on integrations | Confirm and save |
| Gift tracking | Usually notes or a separate app | Suggestions; tracking depends on tools | Per-event status from idea to delivered |
| Navigation | Often links to a maps app | Depends on connected tools | Routes and departure timing for your events |
| Reminders | Well established | Depends on the product | Gift, departure and event alerts |
| Festive experience | Usually limited | Not a typical focus | Celebration-specific themes |

## Live application and demonstration

| Resource | Link |
|---|---|
| Live application | [jashn-mate.amplify.app](https://jashn-mate.amplify.app) |
| Source code | [aryan24cse109-dev/Jashn-Mate](https://github.com/aryan24cse109-dev/Jashn-Mate) |
| Video demonstration (complete application workflow) | [YOUTUBE VIDEO LINK](https://youtu.be/qI5YbgKOCJQ?si=FcIYbwlffO9bPhnW) |

## Key features

### Sign-in and dashboard
- Google sign-in and Cognito account authentication through Amazon Cognito.
- Account-specific data, with total, upcoming, completed and pending event counts.
- Next-festival countdown, recent activity and quick actions.

### Multimodal event creation
- Create events from text, voice, invitation images or PDFs.
- AI extracts each ceremony into an editable draft. Nothing is saved until you confirm.

### Events, calendar and festivals
- Create, edit and cancel events with venue, time zone, gift requirement and notes.
- Versioned saves protect against concurrent edits overwriting each other.
- Month and week views alongside a fixed-date festival and holiday catalog.
- One plan per festival per year: activities, shopping, places, budget and notes.
- Event plans cover pickup, destination, travel mode, time buffer, budget and attendance.

### AI assistant
- Context-aware planning that draws on your events and earlier conversations.
- Coordination across multiple events, including timing and travel.
- Web research where supported.
- Plans are drafts that you can revise, then confirm and save.

### Gift planning
- Suggestions based on budget and recipient preferences.
- Confirmed gifts are saved to the event and tracked from idea to purchased to delivered.
- Reminders for pending gifts.

### Navigation
- Address search and routing with Amazon Location Service.
- Interactive 2D street maps with OpenLayers Canvas rendering, so WebGL is not required.
- Live GPS tracking, route recalculation, estimated duration and arrival time, and arrival check-in.

### Reminders
- Gift, departure, day-before and day-of alerts, with configurable preferences.
- In-app and browser notifications. Email through Amazon SES is optional and depends on the account's SES sending access.

### Festive experience
- Animated themes for Christmas, New Year, Makar Sankranti, Republic Day, Holi, Diwali, Eid and Navratri.
- Responsive layout; motion is turned off for users who request reduced motion.

## Technical architecture

| Layer | Implementation |
|---|---|
| Client and presentation | Next.js 16 (App Router), React 19, Tailwind CSS 4 |
| Authentication and session | Amazon Cognito; tokens held by the Next.js server in encrypted, HTTP-only cookies (iron-session) |
| API and routing | Next.js gateway with an explicit route list, then API Gateway HTTP API with JWT authorization |
| Business logic | Node.js 22 Lambda handlers on arm64; a separate Python (FastAPI) planning agent |
| Artificial intelligence | Groq for extraction, planning and the assistant |
| Media extraction | S3 upload staging and a Step Functions workflow |
| Data and storage | DynamoDB for events, workspace and agent state; S3 for uploads and agent artifacts |
| Geospatial | Amazon Location Service with OpenLayers |
| Reminders | EventBridge Scheduler, Lambda, in-app and browser alerts, optional SES |
| Infrastructure | Amplify hosting, AWS SAM/CloudFormation, IAM, CloudWatch, GitHub Actions |

## System architecture

Solid lines are primary flows. Dotted lines are optional or configuration-dependent.

```mermaid
flowchart TB
    U([User])

    subgraph Client["Presentation and hosting"]
        WEB["Next.js app on AWS Amplify"]
        PROXY["Next.js session and gateway routes"]
    end

    subgraph Identity["Authentication"]
        COG["Amazon Cognito and Google sign-in"]
    end

    subgraph Backend["API and business logic"]
        APIGW["API Gateway HTTP API"]
        LAMBDA["Lambda workspace modules"]
        SFN["Step Functions extraction workflow"]
    end

    subgraph AI["AI and media"]
        GROQ["Groq API"]
        MEDIA["Textract and Transcribe"]
        AGENT["Python planning agent"]
    end

    subgraph Data["Data and secrets"]
        DDB[("DynamoDB")]
        S3[("Amazon S3")]
        SECRETS["Secrets Manager"]
    end

    subgraph Services["Location and reminders"]
        LOC["Amazon Location Service"]
        SCHED["EventBridge Scheduler"]
        SES["Amazon SES"]
    end

    U --> WEB
    WEB --> PROXY
    PROXY <-->|sign-in and tokens| COG
    PROXY -->|API request with JWT| APIGW
    APIGW -->|verify token issuer| COG
    APIGW --> LAMBDA
    LAMBDA -->|read and write| DDB
    LAMBDA -->|upload staging| S3
    LAMBDA -->|start extraction| SFN
    SFN --> LAMBDA
    S3 -.->|media input| MEDIA
    LAMBDA -.->|text and transcription| MEDIA
    LAMBDA -->|AI requests| GROQ
    SECRETS -->|API key| LAMBDA
    LAMBDA -->|search and routes| LOC
    LOC -->|route data| LAMBDA
    SCHED -->|due reminder check| LAMBDA
    LAMBDA -.->|optional email| SES
    SES -.-> U
    WEB -.->|assistant agent| AGENT
    AGENT -.-> DDB
    AGENT -.-> S3
```

### Key decisions
- **Serverless backend:** managed services avoid running our own servers for an event-driven, intermittently used application.
- **Separated responsibilities:** the frontend handles interaction and session; Lambda handles rules and data access.
- **Account-scoped ownership:** handlers take identity from the verified token, never from the request body.
- **Persistent AI context:** saved events and conversation history inform later requests.
- **Asynchronous extraction:** slower media processing runs as a workflow instead of blocking one request.
- **Provider flexibility:** AI provider choice is kept configurable so AWS AI services can be adopted as access allows.

## Application workflow

```mermaid
flowchart TD
    A([Open Jashn Mate]) --> B[Sign in securely]
    B --> C[Personalized dashboard]
    C --> D{Start with}
    D -->|New event| E[Add text, voice, image or PDF]
    E --> F[Extract and review details]
    F --> G[Confirm and save event]
    D -->|Seasonal celebration| S[Select festival]
    G --> H[Open planning]
    S --> H
    H --> I{AI assistance?}
    I -->|No| J[Plan manually]
    I -->|Yes| K[Assistant reads event context]
    K --> L[Proposed plan]
    L --> M{Confirm?}
    M -->|Revise| K
    M -->|Yes| N[Save plan]
    M -->|Discard| O
    J --> N
    N --> O{Gift needed?}
    O -->|Yes| P[Get suggestions or add a gift]
    P --> Q[Select, confirm and store gift]
    O -->|No| R[Set reminders if wanted]
    Q --> R
    R --> T{Navigation needed?}
    T -->|Yes| V[Route and travel time]
    V --> W[Live navigation and arrival]
    T -->|No| X([Ready to celebrate])
    W --> X
```

## AI assistant

```mermaid
sequenceDiagram
    actor User
    participant UI as Frontend
    participant API as Application API
    participant A as Assistant Lambda
    participant DB as DynamoDB
    participant AI as Groq
    participant Ext as Location or web research

    User->>UI: Ask for help
    UI->>API: Send message with session
    API->>A: Forward authenticated request
    A->>DB: Load user events and history
    DB-->>A: Relevant context
    opt Research or travel needed
        A->>Ext: Look up information
        Ext-->>A: Results
    end
    A->>AI: Request and context
    AI-->>A: Recommendation or structured plan
    A->>DB: Update conversation history
    A-->>UI: Draft for review
    UI-->>User: Show proposal
    alt User confirms
        User->>UI: Confirm and save
        UI->>API: Save plan or gift
        API->>A: Authenticated save
        A->>DB: Write records
        A-->>UI: Saved
    else User revises
        User->>UI: Request changes
    end
```

A chat widget returns text. This assistant works with the user's own records, keeps context between sessions and, after confirmation, turns a proposal into event plans and gifts the rest of the app can use.

## AWS services and technology stack

| AWS service | Responsibility | Context |
|---|---|---|
| Amplify | Hosts the Next.js frontend | Production |
| Cognito | User pool, Google sign-in, tokens | Production |
| API Gateway | JWT-protected HTTP API | Production |
| Lambda | Backend logic | Production |
| DynamoDB | Events, workspace data, agent state | Production |
| S3 | Upload staging and agent artifacts | Production |
| Step Functions | Invitation extraction workflow | Production |
| Location Service | Address search, routes, map data | Production |
| Secrets Manager | Groq API key | Production |
| EventBridge Scheduler | Due-reminder checks | Production |
| IAM | Per-function roles within a permissions boundary | Production |
| SAM and CloudFormation | Infrastructure as code | Deployment |
| CloudWatch | Logs | Operations |
| SES | Reminder email | Optional; depends on sending access |
| Textract and Transcribe | Image/PDF text and voice transcription | Provider option |
| Bedrock | Alternative AI provider | Planned, subject to account access |

We chose serverless services to reduce server management and to define the backend as code.

| Category | Technologies |
|---|---|
| Frontend | Next.js, React, Tailwind CSS, TanStack Query, React Hook Form, Zod, FullCalendar, Motion, SVG and canvas |
| Backend | Node.js 22, AWS SDK v3, Zod; Python, FastAPI, Pydantic, boto3 |
| AI | Groq Cloud |
| Database and storage | DynamoDB, S3 |
| Authentication | Cognito, iron-session |
| Media processing | pypdf, python-docx (Python agent) |
| Geospatial | Amazon Location Service, OpenLayers |
| Notifications | In-app, browser notifications, SES |
| Infrastructure as code | AWS SAM, CloudFormation |
| Version control and delivery | Git, GitHub, GitHub Actions with OIDC, Amplify |
| Testing and quality | `node:test`, pytest, Playwright, ESLint |

## Requirements

### Functional
1. Users can sign in and access their own workspace.
2. Users can create events from text, voice, images or PDFs and review them before saving.
3. Users can manage events and festival plans, shown on a synchronized calendar.
4. Users can get AI planning help and confirm changes before they are saved.
5. Users can receive gift suggestions and track gift status.
6. Users can view routes, travel times and arrival status.
7. Users can set reminder preferences.
8. User data persists between sessions.

### Non-functional
These are design goals. They have not all been formally measured or audited.

| Area | Goal |
|---|---|
| Security and isolation | Authenticated requests and per-user data ownership |
| Maintainability | Modules separated by domain |
| Scalability | Managed serverless services; no load testing is claimed |
| Usability and accessibility | Responsive layout and reduced-motion support |
| Error handling | Clear handling of provider and request failures |
| Configuration | Environment variables and managed secrets |
| Reproducibility | Infrastructure templates and a deployment workflow |

## Repository structure

```
frontend/            Next.js app: pages, components, session and gateway routes
backend/             Lambda handlers
  events/
  extraction/
  planner/
  festival/
  gifts/
  navigation/
  reminders/
  profile/
  assistant/
  shared/            Shared code
  agent/             Python planning agent (FastAPI)
infrastructure/      SAM template, deployment bootstrap, template checks
docs/                Architecture, API contract, development guide, deployment runbook
.github/             CI and backend deployment workflow
```

See [Architecture](docs/architecture.md), [API contract](docs/api-contract.md) and [Development guide](docs/development-guide.md).

## Database and API

### Data
DynamoDB holds an **events table** and a **workspace table**, both with streams, plus a separate **agent state table**. Workspace data includes event plans, gifts, reminder preferences, extraction jobs and conversations. Records are scoped to the authenticated account, and version checks with transactions guard concurrent writes.

> **TO VERIFY:** add partition keys, sort keys and indexes from `infrastructure/template.yaml`.

### API
The browser calls Next.js gateway routes, which forward an allow-listed set of requests to API Gateway with the user's Cognito token. API Gateway validates it, and handlers derive resource ownership from it. The workspace API has 34 JWT-protected routes, documented in the [API contract](docs/api-contract.md).

> **TO VERIFY:** add a table with columns HTTP method, endpoint, responsibility and authentication, copied from the API contract.

## Installation and configuration

**Prerequisites:** Git, Node.js 22 or newer, and Python 3 for the planning agent.

```bash
git clone https://github.com/aryan24cse109-dev/Jashn-Mate.git
cd Jashn-Mate
```

### Python agent (optional, for the AI Assistant page)

```bash
cd backend/agent
pip install -r requirements.txt
AGENT_COGNITO_REQUIRED=false AGENT_LOCAL_DEMO=true python3 -m uvicorn app:app --port 8000
```

Windows PowerShell:

```powershell
cd backend/agent
pip install -r requirements.txt
$env:AGENT_COGNITO_REQUIRED="false"; $env:AGENT_LOCAL_DEMO="true"
python -m uvicorn app:app --port 8000
```

These two settings disable Cognito checks. Use them only for local development.

### Frontend

Create `frontend/.env.local`:

```
NEXT_PUBLIC_LOCAL_WORKSPACE=true
NEXT_PUBLIC_AGENT_URL=http://127.0.0.1:8000
```

In a second terminal, from the repository root:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000/login` and sign in with any email and password. This demo mode works only in development builds and keeps data in the browser.

For a production build:

```bash
npm run build
```

### Backend dependencies

From the repository root:

```bash
cd backend
npm install
```

### Environment variables

| Variable | Visibility | Local value |
|---|---|---|
| `NEXT_PUBLIC_LOCAL_WORKSPACE` | Public | `true` |
| `NEXT_PUBLIC_AGENT_URL` | Public | `http://127.0.0.1:8000` |
| `AGENT_COGNITO_REQUIRED` | Server only | `false` |
| `AGENT_LOCAL_DEMO` | Server only | `true` |

The `.env.example` files list the variables for each part. Anything prefixed `NEXT_PUBLIC_` is visible in the browser, so never put secrets there. Cloud features such as sign-in, extraction, routing and reminders need configured AWS resources and provider credentials.

## Production deployment

Deploy the backend first, then the frontend, because the frontend needs the backend's configuration values.

1. **Prepare:** an approved AWS account and region, and a Cognito user pool with Google sign-in.
2. **Backend:** `.github/workflows/deploy-backend.yml` deploys `infrastructure/template.yaml` with AWS SAM and CloudFormation, using GitHub OIDC instead of stored AWS keys.
3. **Configure:** supply the backend outputs and authentication settings to the frontend environment.
4. **Frontend:** deploy the Next.js app with AWS Amplify.
5. **Check:** sign in on the live site and test an event, extraction, routing and reminders.

Follow the [deployment runbook](docs/final-deployment-runbook.md) for exact steps.

## Security and reliability

- Cognito authentication and JWT-protected workspace routes.
- Tokens stay on the server side in encrypted, HTTP-only cookies.
- The gateway forwards only listed routes and checks the origin of every write.
- Ownership comes from the verified token.
- Version checks and DynamoDB transactions prevent silent overwrites.
- Extraction and assistant changes require confirmation.
- Each function has its own IAM role inside a permissions boundary.
- The Groq key is stored in Secrets Manager.

The project has not undergone an external security audit or compliance certification.

## Engineering challenges

| Challenge | Decision |
|---|---|
| Restricted access to some AWS AI services | Use Groq while keeping the provider configurable |
| Reading invitations in several formats | Staged uploads, an extraction workflow and a reviewable draft |
| Keeping assistant context | Persist conversations alongside account data |
| CloudFormation and IAM permissions | Scoped per-function roles and template checks |
| Production authentication | Server-held sessions in front of Cognito |
| Amplify deployment and dependencies | Resolve dependency issues and follow a documented runbook |
| Maps on devices without WebGL | 2D Canvas rendering with OpenLayers |
| Turning AI output into real records | Structured drafts saved only after confirmation |

## Testing and validation

```bash
(cd backend/agent && pytest)        # Python agent tests
(cd backend && npm test)            # Node.js backend tests
(cd frontend && npm run lint)       # Frontend lint
(cd frontend && npm run build)      # Production build check
```

The repository also includes infrastructure template checks and Playwright tooling. No coverage or performance figures are claimed.

> **TO VERIFY:** record the latest test results, and which browser and live-service checks were performed.

## Team and contributions

| Member | Role | Responsibilities |
|---|---|---|
| **Gunjan Agrawal** ([GitHub](https://github.com/Gunjan10-droid)) | Team Lead, Graphic Designer and UI/UX Developer | Visual identity; UI and UX design; festive themes and graphics; responsive frontend; animations; interface refinements |
| **Aryan Agarwal** ([GitHub](https://github.com/aryan24cse109-dev)) | Backend Developer, Cloud Engineer and System Architect | Backend development; system, workflow and API design; database; AWS, IAM and deployment; authentication; event management; extraction, navigation and reminders; integration of frontend, AI and cloud; production deployment and system testing |
| **Shalini Sristi** ([GitHub](https://github.com/Shalini25sristi)) | AI Assistant Integration Developer | Assistant implementation; conversation design; AI planning and gift recommendations; persistent AI workflows; connecting AI responses to application features with the backend developer |

## Future enhancements

- Amazon Bedrock integration once account access is available.
- Secret Santa in production: organiser setup, exclusion-aware draws, private wishlists and anonymous questions.
- Wider festival coverage, including more movable-date festivals.
- Collaborative event planning.
- Improved cross-platform notifications and navigation.
- Deeper AI personalization.
- A mobile application.

## Conclusion and acknowledgements

Jashn Mate connects celebration planning, AI assistance, gift management, navigation and reminders, so preparation stays in one place.

Thanks to **AWS Winter Hacks 2026**, WeMakeDevs and AWS Builder Center, and to the teams behind Next.js, React, Groq, OpenLayers and AWS.

**Jashn Mate — Plan smarter. Celebrate better.**
