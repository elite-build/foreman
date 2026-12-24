---
title: Slotline API
audience: developers integrating online booking
---

# Slotline: a booking API for small clinics

Slotline is a JSON HTTP API. Clinics' own websites and the partner scheduling widget call it. There is no user interface in this project.

## Consumers

- The partner scheduling widget (reads availability, creates bookings)
- Clinic websites (same)
- The clinic's front desk tool, which lists and cancels bookings

## Problems to solve

- Double bookings, because two systems write to one calendar.
- Patients get no reminder and miss appointments.

## Required capabilities

| Capability | Notes |
|---|---|
| List availability | By practitioner and date range; respects working hours and leave |
| Create booking | Holds the slot for 10 minutes until confirmed; idempotent on a client key |
| Confirm or cancel a booking | Cancelling frees the slot at once |
| Reminders | A webhook fires 24 hours before; retried with backoff |
| API keys | One per clinic; rotate without downtime |
| Audit log | Every booking change, with the key that made it |

## Non-functional requirements

- p95 under 200 ms for availability at 50 requests per second.
- All times stored in UTC and returned with the clinic's timezone.
- Personal data of patients is encrypted at rest.

## Not included

- Payments
- A patient-facing app
- Calendar sync with Google or Outlook

## Success

Zero double bookings in the first 3 months of pilot use.
