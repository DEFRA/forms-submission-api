# forms-submission-api

API to track form submissions. Currently tracks file submissions only.

See [docs/](docs/) for documentation.

- [Requirements](#requirements)
  - [Node.js](#nodejs)
- [Local development](#local-development)
  - [Setup](#setup)
  - [Development](#development)
  - [Production](#production)
  - [Npm scripts](#npm-scripts)
  - [Database Migrations](#database-migrations)
- [Integration Tests](#integration-tests)
  - [Prerequisites](#prerequisites)
  - [Running Integration Tests](#running-integration-tests)
    - [Quick Start](#quick-start)
    - [Manual Step-by-Step Execution](#manual-step-by-step-execution)
  - [What the Integration Tests Cover](#what-the-integration-tests-cover)
  - [Test Environment Details](#test-environment-details)
  - [Test Reports](#test-reports)
  - [Troubleshooting](#troubleshooting)
    - [Common Issues:](#common-issues)
    - [Viewing Logs:](#viewing-logs)
- [API endpoints](#api-endpoints)
- [File retention](#file-retention)
- [Docker](#docker)
  - [Development Image](#development-image)
  - [Production Image](#production-image)
- [Swagger](#swagger)
- [Licence](#licence)
  - [About the licence](#about-the-licence)

## Requirements

### Node.js

Please install the Node.js version in [.nvmrc](.nvmrc) using [Node Version Manager `nvm`](https://github.com/creationix/nvm) via:

```bash
cd forms-submission-api
nvm use
```

## Local development

### Setup

1. Install Docker

2. Bring up runtime dependencies

```bash
docker compose up
```

3. Create a `.env` file with the following mandatory environment variables populated at root level:

```text
MONGO_URI=""
MONGO_DATABASE=""
OIDC_JWKS_URI=""
OIDC_VERIFY_AUD=""
OIDC_VERIFY_ISS=""
COGNITO_JWKS_URI=""
COGNITO_CLIENT_ID=""
COGNITO_VERIFY_ISS=""
HTTP_PROXY=
HTTPS_PROXY=
NO_PROXY=
```

For proxy options, see https://www.npmjs.com/package/proxy-from-env which is used by https://github.com/TooTallNate/proxy-agents/tree/main/packages/proxy-agent. It's currently supports Hapi Wreck only, e.g. in the JWKS lookup.

4. **Database setup**: See [Database Migrations](#database-migrations) for information on how database migrations work in this project.

### Development

To run the application in `development` mode run:

```bash
npm run dev
```

### Production

To mimic the application running in `production` mode locally run:

```bash
npm start
```

### Npm scripts

All available Npm scripts can be seen in [package.json](./package.json)
To view them in your command line run:

```bash
npm run
```

## Integration Tests

The integration tests use Docker Compose to create a complete testing environment with MongoDB, LocalStack (for S3 and SQS emulation), two OIDC mock servers, WireMock stubs of the APIs the app calls, and Newman (Postman CLI) for API testing.

### Prerequisites

- Docker and Docker Compose installed
- Node.js (version as specified in `.nvmrc`)

### Running Integration Tests

#### Quick Start

To run the full integration test suite:

```bash
npm run test:integration
```

This command will:

1. Build the app image and start all required services
2. Wait for services to be ready
3. Run the Postman collection tests
4. Clean up all services

#### Manual Step-by-Step Execution

For debugging or development purposes, you can run the integration tests step by step:

1. **Start infrastructure services:**

   ```bash
   npm run test:integration:setup
   ```

2. **Start the application:**

   ```bash
   npm run test:integration:start
   ```

3. **Wait for services to be ready:**

   ```bash
   npm run test:integration:wait
   ```

4. **Run the tests:**

   ```bash
   npm run test:integration:run
   ```

5. **Clean up:**
   ```bash
   npm run test:integration:stop
   ```

### What the Integration Tests Cover

The integration tests verify all the key functionality of the forms-submission-api:

1. **Health Check** - Verifies the API is running
2. **File Ingestion** - Tests the CDP callback endpoint (`POST /file`)
3. **File Status Check** - Tests file existence verification (`GET /file/{fileId}`)
4. **Presigned Link Generation** - Tests secure file access (`POST /file/link`)
5. **File Persistence** - Tests moving files from 7-day to 30-day storage (`POST /files/persist`)
6. **Form Submission** - Tests the form submission flow, with repeaters and with an invalid payload (`POST /submit`)
7. **Error Handling** - Tests validation failures and invalid requests
8. **Batch Operations** - Tests multiple file handling
9. **Submission Records** - Sends a submission message to the queue, then reads the stored record by reference number (`GET /submission/{referenceNumber}`) and by public retrieval ID (`GET /submission/retrieve/{retrievalId}`). A citizen can read only their own submissions. Also the reports (`GET /report/timeline`, `GET /report/earliest-submission`) and reference numbers (`POST /submission/generate-reference-number`)
10. **Linking Submissions** - A signed-in citizen links the submissions made with their email (`POST /form/submissions/link`)
11. **Sign In To Save** - Sends a `RUNNER_SAVE_AND_EXIT_V2` message to the queue, then a citizen lists, opens and deletes their saved form (`/save-and-exit/records`, `GET /form/records`). The old magic-link save and exit is not tested
12. **Admin Dead-Letter Queues** - A submission message the app cannot process moves to the dead-letter queue. A user with the `dead-letter-queues` scope views it, resubmits a fixed copy, deletes it and redrives the queue (`/admin/deadletter/...`)

The tests that read from a queue retry for up to a minute or so, until the app has processed the message.

### Test Environment Details

The integration test environment includes:

- **MongoDB**: Replica set configuration for transaction support
- **LocalStack**: The S3 bucket and the SQS queues, with their dead-letter queues, made by `test/integration/init-localstack.sh`
- **OIDC Mock Server** (`oidc`): The identity provider of Defra users (`test/integration/postman/oidc-config`)
- **Citizen OIDC Mock Server** (`oidc_citizen`): Stands in for forms-identity-ui, the identity provider of citizens (`test/integration/postman/oidc-citizen-config`). It is separate from the Defra one, as in production, so the two sign their tokens with different keys
- **Stubs** (`stubs_test`): WireMock stubs of forms-entitlement-api (the scopes of a user) and forms-manager (the metadata of a form), in `test/integration/stubs`
- **Newman**: Postman CLI for running API test collections

### Test Reports

When running on the main branch, HTML reports are generated:

- Location: `./newman-reports/newman-report.html`
- Includes detailed request/response logs and test results
- Available as CI artifacts in GitHub Actions

### Troubleshooting

#### Common Issues:

1. **Port conflicts**: The tests use ports 3002 (API), 4567, 5556, and 27018. Make sure these are available.

2. **Docker resources**: The integration tests require sufficient Docker resources. Increase Docker memory if needed.

3. **Services not ready**: If tests fail due to services not being ready, increase the wait time in the `test:integration:wait` script.

4. **Clean up**: If services are left running, use:
   ```bash
   npm run test:integration:stop
   ```

#### Viewing Logs:

To view service logs:

```bash
docker compose -f docker-compose.integration-test.yml logs [service_name]
```

Available services: `mongo_test`, `localstack_test`, `oidc`, `oidc_citizen`, `stubs_test`, `app_test`, `newman`

### Database Migrations

This project uses [migrate-mongo](https://www.npmjs.com/package/migrate-mongo) to manage database migrations.

#### Production

In production, migrations run automatically when the Docker container starts via the `scripts/run-migrations-and-start.sh` shell script. This script:

1. Runs all pending migrations (`migrate-mongo up`)
2. Starts the application server
3. Logs migration progress to the container output

**No manual intervention is required** - migrations execute automatically on container startup.

#### Local Development

For local development, you have two options:

##### Option 1: Using Docker (Recommended)

Migrations run automatically when using Docker:

```bash
docker compose up --build forms-submission-api
```

This mimics the production environment and runs migrations via the same shell script.

##### Option 2: Manual Migration Commands

To work with migrations manually, you can install migrate-mongo globally:

```bash
npm install -g migrate-mongo
```

Available migration commands:

```bash
# Check migration status
npm run migrate:status

# Run all pending migrations
npm run migrate:up

# Rollback the last migration
npm run migrate:down

# Create a new migration
npx migrate-mongo create <migration-name> -f migrate-mongo-config.js
```

**Important**: When running migrations manually, ensure your `.env` file contains the correct `MONGO_URI` and `MONGO_DATABASE` values that match your local MongoDB instance.

## API endpoints

| Endpoint               | Description                                                                                     |
| :--------------------- | :---------------------------------------------------------------------------------------------- |
| `GET: /health`         | Health                                                                                          |
| `POST: /file`          | Ingests a file with a 7 day expiry. Called by the CDP uploader as a callback (upon file upload) |
| `GET: /file/{fileId}`  | Checks that a file has been ingested.                                                           |
| `POST: /file/link`     | Creates a link to a file which can be accessed by a user. Valid for 60 minutes.                 |
| `POST: /files/persist` | Extends the expiry to 30 days. Called upon form submission.                                     |

## File retention

S3 lifecycle rules purge expired files. The bucket handles this itself, so the application code does not delete files.

The retention policies for each environment are configured in `https://github.com/DEFRA/cdp-tenant-config/blob/main/environments/{env}/tenants/forms-submission-api.json`, where `{env}` is the environment name. For example, production uses [environments/prod/tenants/forms-submission-api.json](https://github.com/DEFRA/cdp-tenant-config/blob/main/environments/prod/tenants/forms-submission-api.json).

The `cdp-tenant-config` repository is private. You must be a Defra worker to read or change it.

## Docker

### Development image

Build:

```bash
docker build --target development --no-cache --tag forms-submission-api:development .
```

Run:

```bash
docker run -e GITHUB_API_TOKEN -p 3008:3008 forms-submission-api:development
```

### Production image

Build:

```bash
docker build --no-cache --tag forms-submission-api .
```

Run:

```bash
docker run -e GITHUB_API_TOKEN -p 3002:3002 forms-submission-api
```

## Swagger

When running locally, you can view swagger documentation on http://localhost:3002/documentation this is built automatically from the joi schema and Hapi endpoints using Swagger Hapi.

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.
