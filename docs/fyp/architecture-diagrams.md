# Architecture Diagrams

These diagrams are a logical view of the current Mongoose model layer. Most cross-collection links are stored as string identifiers (for example `student_id`, `teacher_id`, `fee_id`) and enforced by application logic; they are not necessarily MongoDB foreign-key constraints.

## Entity relationship diagram

```mermaid
erDiagram
  USER ||--o| STUDENT : "user_id / record_id"
  USER ||--o| TEACHER : "user_id / record_id"
  USER ||--o| PARENT : "user_id / record_id"
  USER ||--o{ AUDIT_LOG : "actor identity"
  USER ||--o{ NOTIFICATION : "recipient identity"
  PARENT ||--o{ STUDENT : "parent_user_id (logical)"
  STUDENT ||--o{ ATTENDANCE : "student_id"
  STUDENT ||--o{ HOMEWORK_SUBMISSION : "student_id"
  STUDENT ||--o{ RESULT : "student_id"
  STUDENT ||--o{ FEE : "student_id"
  STUDENT ||--o{ FEE_PAYMENT : "student_id"
  STUDENT ||--o{ FEE_REFUND : "student_id"
  STUDENT ||--o{ LIBRARY_LOAN : "student_id"
  STUDENT ||--o| TRANSPORT_ASSIGNMENT : "student_id"
  TEACHER ||--o{ TEACHER_ASSIGNMENT : "teacher_id"
  TEACHER ||--o{ HOMEWORK : "teacher_id"
  TEACHER ||--o{ TIMETABLE : "teacher_id"
  SUBJECT ||--o{ TIMETABLE : "subject"
  CLASS ||--o{ SECTION : "class_name"
  CLASS ||--o{ STUDENT : "class_name"
  CLASS ||--o{ SUBJECT : "class_name"
  CLASS ||--o{ TIMETABLE : "class_name"
  SECTION ||--o{ TIMETABLE : "class_name + section"
  SUBJECT ||--o{ TEACHER_ASSIGNMENT : "subject"
  SUBJECT ||--o{ HOMEWORK : "subject"
  EXAM ||--o{ RESULT : "exam_id"
  HOMEWORK ||--o{ HOMEWORK_SUBMISSION : "homework_id"
  FEE ||--o{ FEE_PAYMENT : "fee_id / voucher_id"
  FEE_PAYMENT ||--o{ FEE_REFUND : "payment_id"
  LIBRARY_BOOK ||--o{ LIBRARY_LOAN : "book_id"
  INVENTORY_ITEM ||--o{ INVENTORY_MOVEMENT : "item_id"
  TRANSPORT_VEHICLE ||--o{ TRANSPORT_ROUTE : "vehicle_id"
  TRANSPORT_ROUTE ||--o{ TRANSPORT_ASSIGNMENT : "route_id"

  USER {
    string record_id
    string email
    string role
    string status
  }
  STUDENT {
    string record_id
    string admission_no
    string roll_no
    string class_name
    string section
    string parent_user_id
  }
  PARENT {
    string record_id
    string user_id
    string email
    string linked_students
  }
  TEACHER {
    string record_id
    string user_id
    string email
    string subject
    string status
  }
  TEACHER_ASSIGNMENT {
    string teacher_id
    string class_name
    string section
    string subject
    string academic_session
  }
  ATTENDANCE {
    string student_id
    string date
    string status
    string marked_by
  }
  HOMEWORK {
    string homework_id
    string teacher_id
    string class_name
    string section
    string subject
  }
  HOMEWORK_SUBMISSION {
    string homework_id
    string student_id
    string status
    number marks_awarded
  }
  EXAM {
    string exam_id
    string title
  }
  RESULT {
    string exam_id
    string student_id
    number obtained_marks
    boolean published
  }
  FEE {
    string voucher_id
    string student_id
    number total_amount
    number paid_amount
    number pending_amount
  }
  FEE_PAYMENT {
    string payment_reference
    string fee_id
    string student_id
    number amount
    string verification_status
  }
  FEE_REFUND {
    string refund_reference
    string payment_id
    number refund_amount
    string approval_status
    string disbursement_status
  }
  LIBRARY_BOOK {
    string book_id
    string title
    number total_copies
    number available_copies
  }
  LIBRARY_LOAN {
    string loan_id
    string book_id
    string student_id
    string status
  }
  INVENTORY_ITEM {
    string item_id
    string name
    number quantity_on_hand
  }
  INVENTORY_MOVEMENT {
    string movement_id
    string item_id
    string movement_type
    number quantity
  }
  TRANSPORT_VEHICLE {
    string vehicle_id
    number capacity
  }
  TRANSPORT_ROUTE {
    string route_id
    string vehicle_id
    number monthly_fee
  }
  TRANSPORT_ASSIGNMENT {
    string assignment_id
    string student_id
    string route_id
    string status
  }
```

## Use-case diagram

```mermaid
flowchart LR
  Admin[Admin / Super Admin]
  Teacher[Teacher]
  Student[Student]
  Parent[Parent]
  Visitor[Public Visitor]

  subgraph System[School & College Management System]
    A1([Manage users, classes, sections and subjects])
    A2([Manage fees, payments, refunds and reports])
    A3([Manage library, inventory and transport])
    A4([Review audit logs and school settings])
    T1([View assigned classes and subjects])
    T2([Mark attendance and manage homework])
    T3([Enter results and view teaching timetable])
    S1([View attendance, timetable and results])
    S2([View homework and submit answers])
    S3([View fee vouchers and payment status])
    P1([Link and view own children])
    P2([View child's attendance, homework and results])
    P3([View fees and submit payment evidence])
    V1([Submit admission enquiry/application])
    V2([Send contact message and track request])
    AI([Ask the AI assistant])
  end

  Admin --> A1
  Admin --> A2
  Admin --> A3
  Admin --> A4
  Admin --> AI
  Teacher --> T1
  Teacher --> T2
  Teacher --> T3
  Teacher --> AI
  Student --> S1
  Student --> S2
  Student --> S3
  Student --> AI
  Parent --> P1
  Parent --> P2
  Parent --> P3
  Parent --> AI
  Visitor --> V1
  Visitor --> V2
```

## Level-0 data-flow diagram

```mermaid
flowchart TB
  Admin[Admin]
  Teacher[Teacher]
  Student[Student]
  Parent[Parent]
  Visitor[Public Visitor]

  Web[React Web Application]
  API[Node.js / Express API]
  Auth[Authentication and role / ownership checks]
  DB[(MongoDB Collections)]
  Files[(Private / public upload storage)]
  AI[Optional AI Provider]
  Mail[Optional SMTP / notification delivery]

  Admin -->|management actions| Web
  Teacher -->|attendance, homework, results| Web
  Student -->|portal requests| Web
  Parent -->|child, fee and payment requests| Web
  Visitor -->|admission and contact forms| Web
  Web <-->|HTTPS JSON| API
  API --> Auth
  Auth <-->|live user, role, ownership| DB
  API <-->|records and transactions| DB
  API <-->|authorized documents| Files
  API <-->|prompt and response| AI
  API -->|email / notices where configured| Mail
  API -->|sanitized response| Web
```

## Notes for the viva

- Authentication checks a live account and current role/status; portal authorization also scopes records to the student's parent links or a teacher's current class/section/subject assignments.
- Payment and refund flows use MongoDB transaction and compare-and-set patterns where required; manual bank deposits remain pending until admin verification.
- Private uploads are served only after ownership/role checks; do not present a public demo with real student documents.
- The AI integration is optional and depends on an owner-configured server-side provider key. Never put provider keys in frontend variables.
