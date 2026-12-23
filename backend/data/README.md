# KidsTech JSON prototype data

This directory contains the prototype's JSON data sources.

## Data files

- `schools.json`: tracked sample school records. The backend reads this file when returning the available school list.
- `students.example.json`: tracked empty seed file used to initialize a local student store.
- `students.json`: created automatically on first student registration. It is ignored by Git because it can contain student personal information and password hashes.

## Student record contract

A student record contains:

- `id`: unique student identifier.
- `schoolId`: the school the student belongs to.
- `firstName`, `middleName`, `lastName`: student profile names.
- `username`: normalized username, unique within the school.
- `passwordHash`: bcrypt hash; never store plaintext passwords.
- `role`: `student`.
- `status`: account status.
- `createdAt`: ISO 8601 creation timestamp.

The backend JSON service owns file reads and writes. Frontend pages call service functions and API routes; they must not edit JSON files directly.

## Adding future feature data

When a feature is introduced, define its TypeScript data contract and add its own JSON file only when that feature needs it. Keep related records connected by stable IDs such as `schoolId` and `studentId`. Avoid copying the same profile data into multiple files.

## Prototype limitation

This file-backed store is for local development and single-instance prototyping. It is not a production database and does not provide safe multi-process writes, distributed locking, backups, or database-level transactions. Review and migrate the finalized data contracts to PostgreSQL before production use.
