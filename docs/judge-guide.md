# Blast Radius: how to try it

## What it does, in one minute

When someone changes an API in a pull request, other teams' code can break. Usually nobody finds out until it breaks.

Blast Radius catches it in the pull request:

1. It spots the breaking change.
2. It works out **which teams** use the part that changed.
3. It creates a **Jira work item for each of those teams**.
4. It **holds the pull request** until every team clicks **Acknowledge**.

---

## Start here: the 5-minute test

You need a Jira Cloud site where you're an admin. Any plan works, including Free. **You don't need Bitbucket for this part.**

### Step 1: Install the app

1. Open this link: **[Install Blast Radius for Jira](https://developer.atlassian.com/console/install/3679d6b1-9cc7-4d78-8288-187c260d1d20?signature=AYABeMAs3rozXS71q3nlLIQX18kAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBia%2FdqQvdf5qZ8rcl%2BM24vwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDH4k%2F8jaE4297AsNcgIBEIA7BV1M8PQ4pyXrrnLJBLQxAJaajDIQlfg%2FDtHGEL5PwqP8%2B8iYmklLEZVXqotwPn3Q0W7EWHpomOCskfMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGFJ1aj9lu7834hpn3gve7NAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMUqNpnsocjYIVSGzfAgEQgDtBsdF8vqPgoNO0LjK5MLlUDrE3TpWvSJ2MEmxUSDt05y8RANzgrCxFOgu6DQdsLDEltF8WpSK7YMdu4QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYkTusHb5NgdKeuxHnEXVioAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwdNZilavWVAI0LILwCARCAO%2FW85Yq6Y62HAG%2FqXha07yu%2BGdPYFDoMwNZzvGA9B0AO4u6rCAm%2BXYIsuz2xpA04AV5B962jKIHaWqemAgAAAAAMAAAQAAAAAAAAAAAAAAAAAPlG7cjL5lM1tiq2BrqxnbP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIMvbVxQeP1sf5ZnAuWxmuaP%2BoGvuBD1itksM3y9UbI4%2Fnw%2BybqBqTzgNqfN2kDPyHIL5de592CbnKObTtOM9Sm1rg%3D&product=jira)**
2. Choose your Jira site.
3. Click **Install**.
4. When you see **Installation successful**, close the dialog.

### Step 2: Open Blast Radius

1. In Jira, click the **gear icon** (Settings, top right).
2. Click **Apps**.
3. In the left menu, click **Blast Radius**.

You'll see the **Try it** tab.

### Step 3: Add the sample data

1. Leave the space as it is, or pick another. Any space works.
2. Click **Add sample data**.

This adds a pretend **Payments API** and two pretend teams that use it: **Checkout (sample)** and **Ledger (sample)**. You are the owner of both, so you can sign off for either.

### Step 4: Break the API

1. Click **Remove a response field**.
2. Click **Open sample pull request**.

You'll see:

- **Sample PR #1 is blocked by the merge check.**
- Two new Jira work items, one for each team, with their keys (for example KAN-2 and KAN-3).

### Step 5: Sign off as each team

1. In that message, click the work item key next to **Checkout (sample)**. The work item opens.
2. On the right side of the work item, find **Blast Radius** (click it to open it if it's folded). It explains exactly what breaks for this team.
3. Click **Acknowledge**.
4. Do the same for the **Ledger** work item.

### Step 6: Merge

1. Go back to the **Try it** page.
2. Click **Refresh**. The pull request is now **ready to merge**.
3. Click **Merge**.

### Step 7: See the overview

In Jira's top menu, click **Apps, then Blast Radius**. The dashboard shows blocked pull requests, which teams are still waiting, and who depends on which API.

**That's the whole idea.** The next two parts are optional.

---

## Optional: ask Rovo (2 minutes)

*Needs a site with Rovo. If you don't see an **Ask Rovo** button, your site doesn't have it (the Free plan doesn't), so skip this part. A free developer site (go.atlassian.com/cloud-dev) includes Rovo.*

1. If every team has already signed off, repeat Step 4 to get a new blocked pull request.
2. Click **Ask Rovo** and choose the **Blast Radius** agent.
3. Type any of these:
   - `What do I need to acknowledge?`
   - `Who uses GET /refunds/{refundId}?`
   - `Acknowledge` followed by a team's work item key, for example `Acknowledge KAN-5`

Rovo gives the same answers as the panel and follows the same rules: only a team's owner can acknowledge for that team.

---

## Optional: use it from a coding agent (MCP, 3 minutes)

A developer's AI coding assistant can ask Blast Radius **"what breaks if I change this?"** *before* opening a pull request.

1. Turn on the tools (org admins only):
   1. Go to **admin.atlassian.com**, then **Apps**, then **Sites**, and open your site.
   2. Open **Connected apps**, then **Blast Radius**, then the **Tools** tab.
   3. Click **Enable tools**.
2. Add Blast Radius to your MCP client. For example, in Claude Code run:
   ```
   claude mcp add --transport http blast-radius https://mcp.atlassian.com/forge/3679d6b1-9cc7-4d78-8288-187c260d1d20
   ```
3. Restart Claude Code, type `/mcp`, choose **blast-radius** and sign in with your Atlassian account.
4. Ask: `What breaks if I change POST /refunds?`

Only people can acknowledge. Coding agents can ask questions, but they can't sign off for a team.

---

## Optional: a real Bitbucket pull request (15 minutes)

This is the full product. Each step below is short.

**Before you start:** you need a Bitbucket workspace that belongs to an organisation. Forge apps don't work in personal workspaces. To create a free one, go to **admin.atlassian.com**, choose your organisation, then **Apps, then Atlassian apps, then Bitbucket**.

### A. Create a repository

1. In Bitbucket, click **Create repository**.
2. Name it `payments-api`. Keep **main** as the default branch.
3. Add a file called `openapi.yaml`. Copy its content from the [sample `openapi.yaml`](#sample-openapiyaml) at the end of this guide.
4. Commit it to **main**.

### B. Install the Bitbucket app

1. Open this link: **[Install Blast Radius for Bitbucket](https://developer.atlassian.com/console/install/6f010c71-f1ea-423f-ad71-10549abf011a?signature=AYABeK58tAayMszkOS0wXrmeM%2F0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBia%2FdqQvdf5qZ8rcl%2BM24vwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDH4k%2F8jaE4297AsNcgIBEIA7BV1M8PQ4pyXrrnLJBLQxAJaajDIQlfg%2FDtHGEL5PwqP8%2B8iYmklLEZVXqotwPn3Q0W7EWHpomOCskfMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGFJ1aj9lu7834hpn3gve7NAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMUqNpnsocjYIVSGzfAgEQgDtBsdF8vqPgoNO0LjK5MLlUDrE3TpWvSJ2MEmxUSDt05y8RANzgrCxFOgu6DQdsLDEltF8WpSK7YMdu4QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYkTusHb5NgdKeuxHnEXVioAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwdNZilavWVAI0LILwCARCAO%2FW85Yq6Y62HAG%2FqXha07yu%2BGdPYFDoMwNZzvGA9B0AO4u6rCAm%2BXYIsuz2xpA04AV5B962jKIHaWqemAgAAAAAMAAAQAAAAAAAAAAAAAAAAAIZQMMyBMG7GKaADhhCHvVr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKJ6wHbaAA%2BRepGP6UQQdDRs14wk7vgxK6ZzFSF2fZp%2FqwWnAtosKtOECSQ5kR%2FOXFVtb5tDoALl7fhYPbXnwUL%2FX4%3D&product=bitbucket)**
2. Choose your workspace and click **Install**.

### C. Turn on the check for your repository

1. In the left sidebar, click the three dots (**...**) next to `payments-api`, then **Repository settings**.
2. Click **Custom merge checks**.
3. Click **Add check**, choose **Blast Radius**, and choose the **main** branch. Click **Save**.

> **On Bitbucket Free,** the check is a *warning*: it shows the result but doesn't stop the merge. Blocking the merge ("Required") needs Bitbucket Premium. Everything else works the same.

### D. Connect Bitbucket to Jira

1. **In Jira:** open Blast Radius (Step 2), then the **Bitbucket connection** tab, then click **Create connection code**. Click in the code box, press **Ctrl+A**, then **Ctrl+C** to copy it (on a Mac, Cmd+A and Cmd+C). The code is shown only once.
2. **In Bitbucket:** the **gear icon**, then **Workspace settings**, then **Blast Radius** (under Forge Apps).
3. Paste the code and click **Save and test**.

You'll see **Connected**.

### E. Tell Blast Radius who uses the API

1. **In Jira:** open Blast Radius, then the **Find account IDs** tab. Type your name in **Person** and copy the **Account ID** that appears.
2. Open the **Import / export** tab.
3. Paste the [sample registry](#sample-registry) from the end of this guide.
4. Replace these placeholders:
   - `<workspace>`: your Bitbucket workspace name;
   - `<your account ID>`: the ID you copied (**2 places**);
   - `KAN`: a space key from your site, only if you don't have a space called KAN.
5. Click **Check**, then **Save**.

### F. Break the API

1. In Bitbucket, open `openapi.yaml` and click **Edit**.
2. Find `Refund:` near the bottom.
3. Make 2 changes:
   - In `required: [...]`, delete `currency,`.
   - Delete the two lines `currency:` and `$ref: '#/components/schemas/Currency'` under it.
4. Click **Commit** and **tick "Create a pull request for this change"**. Without the tick there is no pull request, so there is nothing to check.

Within a minute, the pull request shows **Blast Radius: Did not pass**. Click it to see what breaks, which teams are affected, and their new Jira work items.

### G. Sign off and pass

1. In Jira, open each team's work item (the keys are in the check's report) and click **Acknowledge**.
2. In Bitbucket, click the **Rerun** button next to Blast Radius.

The check passes.

---

## If something looks wrong

| You see | Do this |
|---|---|
| Blast Radius isn't in the Apps settings menu | Refresh the page and wait a minute. |
| No **Ask Rovo** button | Your site has no Rovo. Everything else still works. |
| "Only … can acknowledge", with no name or the wrong name | The account ID in the registry is wrong. Fix it in **Import / export**. |
| **Check** shows errors | A placeholder like `<your account ID>` is still in the text. |
| No check on the pull request | Add the check in the repository's **Repository settings** (step C). |
| "Isn't connected to Jira" | Redo step D. |
| The check still waits for a team that signed off | Click **Rerun** on the check in Bitbucket. |

---

## Sample `openapi.yaml`

```yaml
openapi: 3.0.3
info:
  title: Payments API
  version: 1.5.0
  description: |
    Synthetic demo service for the Blast Radius project.
    Takes card payments and issues refunds. Amounts are integers in the
    smallest currency unit (for example, cents).
  contact:
    name: Payments team
servers:
  - url: https://payments.example.com/v1
security:
  - bearerAuth: []
tags:
  - name: Payments
  - name: Refunds

paths:
  /payments:
    post:
      tags: [Payments]
      operationId: createPayment
      summary: Create a payment
      parameters:
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreatePaymentRequest'
      responses:
        '201':
          description: Payment created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Payment'
        '400':
          $ref: '#/components/responses/BadRequest'
        '409':
          $ref: '#/components/responses/Conflict'
    get:
      tags: [Payments]
      operationId: listPayments
      summary: List payments
      parameters:
        - name: status
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/PaymentStatus'
        - name: customerId
          in: query
          required: false
          schema:
            type: string
        - $ref: '#/components/parameters/Limit'
        - $ref: '#/components/parameters/Cursor'
      responses:
        '200':
          description: A page of payments
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PaymentList'

  /payments/{paymentId}:
    parameters:
      - $ref: '#/components/parameters/PaymentId'
    get:
      tags: [Payments]
      operationId: getPayment
      summary: Get a payment
      responses:
        '200':
          description: The payment
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Payment'
        '404':
          $ref: '#/components/responses/NotFound'

  /payments/{paymentId}/capture:
    parameters:
      - $ref: '#/components/parameters/PaymentId'
    post:
      tags: [Payments]
      operationId: capturePayment
      summary: Capture an authorized payment
      parameters:
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: false
        content:
          application/json:
            schema:
              type: object
              properties:
                amount:
                  type: integer
                  minimum: 1
                  description: Amount to capture. Defaults to the full authorized amount.
      responses:
        '200':
          description: Payment captured
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Payment'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'

  /payments/{paymentId}/refunds:
    parameters:
      - $ref: '#/components/parameters/PaymentId'
    get:
      tags: [Refunds]
      operationId: listRefundsForPayment
      summary: List refunds for a payment
      responses:
        '200':
          description: Refunds for the payment
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/Refund'
        '404':
          $ref: '#/components/responses/NotFound'

  /refunds:
    post:
      tags: [Refunds]
      operationId: createRefund
      summary: Refund a payment, fully or partly
      parameters:
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreateRefundRequest'
      responses:
        '201':
          description: Refund created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Refund'
        '400':
          $ref: '#/components/responses/BadRequest'
        '404':
          $ref: '#/components/responses/NotFound'

  /refunds/{refundId}:
    parameters:
      - name: refundId
        in: path
        required: true
        schema:
          type: string
          example: re_8Hk2Lm
    get:
      tags: [Refunds]
      operationId: getRefund
      summary: Get a refund
      responses:
        '200':
          description: The refund
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Refund'
        '404':
          $ref: '#/components/responses/NotFound'

components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer

  parameters:
    PaymentId:
      name: paymentId
      in: path
      required: true
      schema:
        type: string
        example: pay_3Jd9Qx
    IdempotencyKey:
      name: Idempotency-Key
      in: header
      required: false
      description: Send the same key to safely retry a request.
      schema:
        type: string
        maxLength: 64
    Limit:
      name: limit
      in: query
      required: false
      schema:
        type: integer
        minimum: 1
        maximum: 100
        default: 20
    Cursor:
      name: cursor
      in: query
      required: false
      schema:
        type: string

  schemas:
    Currency:
      type: string
      description: ISO 4217 currency code.
      pattern: '^[A-Z]{3}$'
      example: EUR

    PaymentStatus:
      type: string
      enum: [requires_capture, succeeded, failed, canceled]

    RefundReason:
      type: string
      enum: [duplicate, fraudulent, requested_by_customer]

    RefundStatus:
      type: string
      enum: [pending, succeeded, failed]

    CreatePaymentRequest:
      type: object
      required: [amount, currency, customerId]
      properties:
        amount:
          type: integer
          minimum: 1
        currency:
          $ref: '#/components/schemas/Currency'
        customerId:
          type: string
        description:
          type: string
          maxLength: 255
        capture:
          type: boolean
          default: true
          description: Set to false to only authorize now and capture later.
        metadata:
          $ref: '#/components/schemas/Metadata'

    Payment:
      type: object
      required: [id, amount, currency, status, customerId, createdAt]
      properties:
        id:
          type: string
          example: pay_3Jd9Qx
        amount:
          type: integer
        amountRefunded:
          type: integer
        currency:
          $ref: '#/components/schemas/Currency'
        status:
          $ref: '#/components/schemas/PaymentStatus'
        customerId:
          type: string
        description:
          type: string
        createdAt:
          type: string
          format: date-time
        metadata:
          $ref: '#/components/schemas/Metadata'

    PaymentList:
      type: object
      required: [data, hasMore]
      properties:
        data:
          type: array
          items:
            $ref: '#/components/schemas/Payment'
        hasMore:
          type: boolean
        nextCursor:
          type: string

    CreateRefundRequest:
      type: object
      required: [paymentId, currency]
      properties:
        paymentId:
          type: string
        amount:
          type: integer
          minimum: 1
          description: Amount to refund. Defaults to the full remaining amount.
        currency:
          $ref: '#/components/schemas/Currency'
        metadata:
          $ref: '#/components/schemas/Metadata'

    Refund:
      type: object
      required: [id, paymentId, amount, currency, status, createdAt]
      properties:
        id:
          type: string
          example: re_8Hk2Lm
        paymentId:
          type: string
        amount:
          type: integer
        currency:
          $ref: '#/components/schemas/Currency'
        status:
          $ref: '#/components/schemas/RefundStatus'
        createdAt:
          type: string
          format: date-time
        metadata:
          $ref: '#/components/schemas/Metadata'

    Metadata:
      type: object
      description: Up to 20 key/value pairs for your own use.
      maxProperties: 20
      additionalProperties:
        type: string
        maxLength: 500

    Error:
      type: object
      required: [code, message]
      properties:
        code:
          type: string
        message:
          type: string
        requestId:
          type: string

  responses:
    BadRequest:
      description: The request is invalid
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    NotFound:
      description: The resource was not found
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    Conflict:
      description: The request conflicts with the current state
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
```

## Sample registry

```yaml
apis:
  - id: payments-api
    name: Payments API
    repository: <workspace>/payments-api
    contractFile: openapi.yaml
    providerProject: KAN
consumers:
  - id: checkout
    team: Checkout
    project: KAN
    owner: <your account ID>
    uses:
      - api: payments-api
        operations:
          - POST /payments
          - GET /payments/{paymentId}
          - POST /refunds
  - id: ledger
    team: Ledger
    project: KAN
    owner: <your account ID>
    uses:
      - api: payments-api
        operations:
          - GET /payments/{paymentId}
          - GET /refunds/{refundId}
```

---

Everything runs on Atlassian's own platform (Forge), with no outside servers. Your data stays in your Atlassian site. [Privacy policy](https://www.vrpesala.com/blast-radius/privacy)
