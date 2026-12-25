import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LOAN_REQUEST_ACCESS_ROLES,
  LOAN_REQUEST_CREATE_ROLES,
  LOAN_REQUEST_REVIEW_ROLES,
  LOAN_REQUEST_STATUS_VALUES,
  ROLE_VALUES,
  canAccessLoanRequests,
  canCreateLoanRequest,
  canDecideLoanRequest,
  canReviewLoanRequests,
  type Role,
} from '../api/_shared/domain';

test('president role and loan request statuses/constants are defined', () => {
  assert.ok(ROLE_VALUES.includes('president'));
  assert.deepEqual(LOAN_REQUEST_STATUS_VALUES, ['PENDING', 'APPROVED', 'REJECTED', 'FULFILLED']);
  assert.deepEqual(LOAN_REQUEST_CREATE_ROLES, ['treasurer', 'secretary', 'president']);
  assert.deepEqual(LOAN_REQUEST_REVIEW_ROLES, ['president', 'super_admin']);
  assert.deepEqual(LOAN_REQUEST_ACCESS_ROLES, [
    'treasurer',
    'secretary',
    'president',
    'super_admin',
  ]);
});

test('loan request role permissions are enforced by helper functions', () => {
  const cases: Array<[Role, boolean, boolean, boolean]> = [
    // role, create, review, access
    ['treasurer', true, false, true],
    ['secretary', true, false, true],
    ['president', true, true, true],
    ['super_admin', false, true, true],
    ['auditor', false, false, false],
  ];

  for (const [role, create, review, access] of cases) {
    assert.equal(canCreateLoanRequest(role), create, `${role} create`);
    assert.equal(canReviewLoanRequests(role), review, `${role} review`);
    assert.equal(canAccessLoanRequests(role), access, `${role} access`);
  }
  assert.equal(canCreateLoanRequest(null), false);
  assert.equal(canReviewLoanRequests(undefined), false);
  assert.equal(canAccessLoanRequests(null), false);
});

test('self-approval is blocked and president requests require super admin approval', () => {
  const request = (requesterId: string, requesterRole: Role) => ({
    requesterId,
    requesterRole,
  });

  // President can decide requests filed by other officers (treasurer/secretary).
  assert.equal(
    canDecideLoanRequest({ id: 'president-1', role: 'president' }, request('treasurer-1', 'treasurer')),
    true,
  );
  assert.equal(
    canDecideLoanRequest({ id: 'president-1', role: 'president' }, request('secretary-1', 'secretary')),
    true,
  );

  // Nobody can decide their own request.
  assert.equal(
    canDecideLoanRequest({ id: 'president-1', role: 'president' }, request('president-1', 'president')),
    false,
  );
  assert.equal(
    canDecideLoanRequest({ id: 'super-1', role: 'super_admin' }, request('super-1', 'super_admin')),
    false,
  );

  // President requests require super admin, even from another president.
  assert.equal(
    canDecideLoanRequest({ id: 'president-1', role: 'president' }, request('president-2', 'president')),
    false,
  );
  assert.equal(
    canDecideLoanRequest({ id: 'super-1', role: 'super_admin' }, request('president-1', 'president')),
    true,
  );

  // Super admin can decide officer requests; other roles cannot decide anything.
  assert.equal(
    canDecideLoanRequest({ id: 'super-1', role: 'super_admin' }, request('treasurer-1', 'treasurer')),
    true,
  );
  assert.equal(
    canDecideLoanRequest({ id: 'treasurer-1', role: 'treasurer' }, request('secretary-1', 'secretary')),
    false,
  );
  assert.equal(
    canDecideLoanRequest({ id: 'secretary-1', role: 'secretary' }, request('treasurer-1', 'treasurer')),
    false,
  );
  assert.equal(
    canDecideLoanRequest({ id: 'auditor-1', role: 'auditor' }, request('treasurer-1', 'treasurer')),
    false,
  );
});
