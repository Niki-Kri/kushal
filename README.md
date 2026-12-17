# Kushal

*Care without distance. Well-being across generations.*

**Under development · AWS Winter Hacks · 17–20 December 2026**

This repository contains the project roadmap and initial Git configuration. There is no runnable application, demo or AWS deployment yet.

## Why Kushal?

When family members live apart, a missing check-in can leave everyone wondering who should follow up. Kushal aims to help families and authorized caregivers coordinate everyday care for older adults and infants. During winter, a recent indoor temperature reading could give caregivers useful context when reviewing a change in routine.

## Planned workflow

1. A caregiver records daily activities such as an older adult’s check-in or an infant’s feeding and sleep.
2. Kushal compares recorded activity with the person’s usual routine. A missing entry stays marked as unconfirmed.
3. If several observations warrant follow-up, authorized family members see one alert with the reasons and the relevant records.
4. A family member acknowledges the alert, arranges a check-in and records the outcome before resolving it on the shared timeline.

## Planned technology

| Area | Tools and services |
| --- | --- |
| Web interface | React, TypeScript, Vite, Tailwind CSS and AWS Amplify Hosting |
| API and local storage | Python, FastAPI and SQLite |
| Cloud backend | AWS SAM, Amazon API Gateway, AWS Lambda, DynamoDB, Cognito and EventBridge |
| Read-only assistant | Amazon Bedrock, subject to model access and safety testing |

The [master roadmap](docs/roadmap.md) defines the scope, architecture, proposed API and testing plan.

## Privacy and safety

Use fictional data only for development and demos. Keep credentials and real care records out of Git. Any shared `.env.example` file should contain only variable names and safe placeholders.

Kushal is intended for non-clinical coordination. It cannot diagnose conditions, recommend medication changes or provide emergency response. A missing record does not prove an activity was missed.

## Team

- **Niki Kumari** leads the team, owns the repository and develops the frontend.
- **Nilesh Kumar** develops the backend, AI and AWS backend infrastructure.

OpenAI Codex assisted with the initial documentation and Git configuration.
