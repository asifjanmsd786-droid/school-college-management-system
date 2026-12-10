# Manual Acceptance Test Record

Use this template with dedicated synthetic accounts. Do not record real passwords, access tokens, student personal information or payment account details. Mark a test **Pass** only after performing it in the running application and saving safe evidence (redacted screenshot or test reference).

**Build/commit tested:**  
**Environment:** Local / Preview  
**Tester and date:**  
**Database:** Dedicated test database only  

| ID | Role | Test | Expected result | Result (Not run / Pass / Fail) | Evidence / Bug ID |
|---|---|---|---|---|---|
| ADM-01 | Admin | Sign in with active admin account | Admin portal opens; session is valid | Not run | |
| ADM-02 | Admin | Create a class and section | Records save and appear in lists | Not run | |
| ADM-03 | Admin | Create a subject and teacher | Records save with correct validation | Not run | |
| ADM-04 | Admin | Create a student and assign class/section | Student appears in correct roster | Not run | |
| ADM-05 | Admin | Review a pending bank-deposit payment | Payment remains pending until explicit approval; approval updates ledger and voucher once | Not run | |
| ADM-06 | Admin | Review audit/report pages | Actions and totals are consistent with stored records | Not run | |
| TCH-01 | Teacher | Sign in and open assigned classes | Only current assigned classes/sections are visible | Not run | |
| TCH-02 | Teacher | Mark attendance | Attendance saves once for the correct class/date | Not run | |
| TCH-03 | Teacher | Create homework and review a submission | Only assigned subject/class scope is available | Not run | |
| TCH-04 | Teacher | Enter/view results | Only currently assigned subject marks are exposed | Not run | |
| TCH-05 | Teacher | Attempt another teacher's class/subject | Access is denied without leaking records | Not run | |
| STU-01 | Student | Sign in and view dashboard | Only the student's own data is displayed | Not run | |
| STU-02 | Student | View attendance, timetable and published results | Data matches the student's current class and identity | Not run | |
| STU-03 | Student | Open homework and submit an answer | Submission is stored and visible to the authorized teacher | Not run | |
| STU-04 | Student | View fee voucher and payment history | Only own fees/payments are visible | Not run | |
| PAR-01 | Parent | Sign in and link a child | Verification and ownership checks succeed only for a valid eligible child | Not run | |
| PAR-02 | Parent | View child attendance/homework/results | Only currently linked children are visible | Not run | |
| PAR-03 | Parent | Submit a bank-deposit payment with a demo slip | Payment is stored as pending; voucher is not credited before approval | Not run | |
| PAR-04 | Parent | Unlink child, then reuse old session | Former parent immediately loses access to that child's records | Not run | |
| PUB-01 | Public | Submit admission application | Validation and confirmation/reference work | Not run | |
| PUB-02 | Public | Submit contact message | Confirmation appears; admin can review it | Not run | |
| PUB-03 | Public | Track an application/request | Only the intended status/reference information is shown | Not run | |
| SEC-01 | Security | Use an inactive/deleted user's old token | Session is rejected | Not run | |
| SEC-02 | Security | Read another user's private upload | Request is denied | Not run | |
| SEC-03 | Security | Try to access a legacy child linked to another parent | Child is not disclosed | Not run | |

## Defect capture format

For every failed test, add a row to [the FYP bug log](bug-log.md) with:

1. Test ID and exact commit/environment.
2. Role used (never the password/token).
3. Reproduction steps using synthetic records.
4. Expected versus actual result and HTTP status, if applicable.
5. Safe evidence reference.
6. Fix commit and the exact retest result.

Do not mark the project deployment-ready while any required test is **Fail** or **Not run**.
