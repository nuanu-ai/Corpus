# Get a first answer from your own workspace

After the [quick start](../README.md#quick-start), sign up and upload the following three `.txt` files to your company. Northstar and its documents are fictional.

**`northstar-agreement.txt`**

```text
Signed Northstar Services Agreement, 12 June 2026. Clause 4: Invoices are due 14 calendar days after receipt. Only a signed amendment can change this term.
```

**`northstar-amendment.txt`**

```text
Signed Northstar Amendment 1, 24 June 2026. For invoices received on or after 1 July 2026, this amendment replaces clause 4 with payment due 10 calendar days after receipt. The day of receipt is day 0. Weekends do not change the deadline.
```

**`northstar-invoice.txt`**

```text
Invoice NS-104 for Northstar Services. Total payable USD 4,800. The accounts payable team recorded receipt on 3 July 2026.
```

1. Wait for the files to finish processing. The document outbox runs once per minute. If the files stay pending, check that `npm run services` is still running and inspect the local [Inngest console](http://localhost:8288).
2. Search for `Northstar` and check that the results include the three source files. This step works without a model key.
3. With `ANTHROPIC_API_KEY` set, ask the company chat, “What amount and payment deadline should accounts payable enter for Northstar invoice NS-104? Link the supporting documents.”
4. Verify that the answer gives **USD 4,800 by 13 July 2026**, cites the invoice and signed amendment, and applies the 10-day window from the amendment. Open the sources to confirm the receipt date and payment term.
