const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERT FAIL: ${message}`);
  }
}

function adminHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (ADMIN_PASSWORD) {
    const token = Buffer.from(`admin:${ADMIN_PASSWORD}`, 'utf8').toString('base64');
    headers.Authorization = `Basic ${token}`;
  }
  return headers;
}

async function reqJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Expected JSON from ${url}, got status ${res.status}: ${text.slice(0, 200)}`);
  }
  return { res, data };
}

async function main() {
  let createdGroupId = null;

  try {
    console.log(`Testing against ${BASE_URL} ...`);

    // 0. Health check
    const health = await reqJson(`${BASE_URL}/health`);
    assert(health.res.status === 200 && health.data?.ok === true, 'Health check failed');

    // Baseline stats
    const baseStatsRes = await reqJson(`${BASE_URL}/api/admin/stats`, {
      headers: adminHeaders(),
    });
    assert(baseStatsRes.res.status === 200, `Stats failed: ${baseStatsRes.res.status}`);
    const baseStats = baseStatsRes.data;

    // 1. Create group with 3 members
    const groupName = `__smoke_test_${Date.now()}`;
    const createRes = await reqJson(`${BASE_URL}/api/admin/groups`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        name: groupName,
        leaderName: 'Smoke Leader',
        members: ['Nguyen Van A', 'Tran Thi B', 'Le Van C'],
      }),
    });
    assert(createRes.res.status === 201, `Create group failed: ${createRes.res.status}`);
    createdGroupId = createRes.data.id;
    const token = createRes.data.token;
    assert(createdGroupId > 0 && token, 'Group id or token missing');
    assert(createRes.data.members.length === 3, 'Expected 3 created members');

    const [m1, m2, m3] = createRes.data.members;

    // 2. GET public group info by token
    const pubRes = await reqJson(`${BASE_URL}/api/public/g/${encodeURIComponent(token)}`);
    assert(pubRes.res.status === 200, `Public GET failed: ${pubRes.res.status}`);
    assert(pubRes.data.group.name === groupName, 'Public group name mismatch');
    assert(pubRes.data.members.length === 3, 'Public members count mismatch');

    // 3. Invalid token returns 404
    const badTokenRes = await reqJson(`${BASE_URL}/api/public/g/khong-ton-tai-123`);
    assert(badTokenRes.res.status === 404, 'Expected 404 for invalid token');

    // 4. Confirm receive for 2 members (m1, m2)
    const recRes = await reqJson(`${BASE_URL}/api/public/g/${encodeURIComponent(token)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'receive',
        memberIds: [m1.id, m2.id],
        confirmedBy: 'Smoke Leader',
      }),
    });
    assert(recRes.res.status === 200, `Confirm receive failed: ${recRes.res.status}`);
    assert(recRes.data.done.length === 2, `Expected 2 done receive, got ${recRes.data.done.length}`);
    assert(recRes.data.rejected.length === 0, 'Expected 0 rejected receive');

    // 5. Try return for m3 (never received) -> must be rejected
    const badRetRes = await reqJson(`${BASE_URL}/api/public/g/${encodeURIComponent(token)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'return',
        memberIds: [m3.id],
        confirmedBy: 'Smoke Leader',
      }),
    });
    assert(badRetRes.res.status === 200, `Return reject check failed: ${badRetRes.res.status}`);
    assert(badRetRes.data.done.length === 0, 'Expected 0 done return for unreceived member');
    assert(
      badRetRes.data.rejected.length === 1 && badRetRes.data.rejected[0].id === m3.id,
      'Expected m3 in rejected array'
    );

    // 6. Confirm return for m1 (received)
    const retRes = await reqJson(`${BASE_URL}/api/public/g/${encodeURIComponent(token)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'return',
        memberIds: [m1.id],
        confirmedBy: 'Smoke Leader',
      }),
    });
    assert(retRes.res.status === 200, `Confirm return failed: ${retRes.res.status}`);
    assert(retRes.data.done.length === 1 && retRes.data.done[0].id === m1.id, 'Expected m1 returned');

    // 7. Re-receive m1 should be skipped
    const dupRecRes = await reqJson(`${BASE_URL}/api/public/g/${encodeURIComponent(token)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'receive',
        memberIds: [m1.id],
        confirmedBy: 'Smoke Leader',
      }),
    });
    assert(dupRecRes.res.status === 200, 'Duplicate receive check failed');
    assert(dupRecRes.data.skipped.length === 1, 'Expected m1 in skipped array');

    // 8. Check stats delta
    const afterStatsRes = await reqJson(`${BASE_URL}/api/admin/stats`, {
      headers: adminHeaders(),
    });
    assert(afterStatsRes.res.status === 200, 'After stats failed');
    const afterStats = afterStatsRes.data;
    assert(afterStats.totalMembers === baseStats.totalMembers + 3, 'totalMembers delta mismatch');
    assert(afterStats.received === baseStats.received + 2, 'received delta mismatch');
    assert(afterStats.returned === baseStats.returned + 1, 'returned delta mismatch');
    assert(afterStats.holding === baseStats.holding + 1, 'holding delta mismatch');
    assert(afterStats.notReceived === baseStats.notReceived + 1, 'notReceived delta mismatch');

    // 9. Check QR PNG endpoint
    const qrRes = await fetch(`${BASE_URL}/api/admin/groups/${createdGroupId}/qr.png`, {
      headers: adminHeaders(),
    });
    assert(qrRes.status === 200, `QR endpoint failed: ${qrRes.status}`);
    assert(
      (qrRes.headers.get('content-type') || '').includes('image/png'),
      'QR endpoint did not return image/png'
    );

    // 10. Check CSV export
    const csvRes = await fetch(`${BASE_URL}/api/admin/export.csv`, {
      headers: adminHeaders(),
    });
    assert(csvRes.status === 200, `CSV export failed: ${csvRes.status}`);
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    assert(
      csvBuf.length >= 3 && csvBuf[0] === 0xef && csvBuf[1] === 0xbb && csvBuf[2] === 0xbf,
      'CSV missing UTF-8 BOM'
    );
    const csvText = csvBuf.slice(3).toString('utf8');
    assert(csvText.includes(groupName), 'CSV missing test group');
    assert(csvText.includes('Nguyen Van A'), 'CSV missing member Nguyen Van A');
    assert(csvText.includes('Đã trả'), 'CSV missing status Đã trả');
    assert(csvText.includes('Đang giữ'), 'CSV missing status Đang giữ');
    assert(csvText.includes('Chưa nhận'), 'CSV missing status Chưa nhận');

    // 11. Cleanup (delete group)
    const delRes = await reqJson(`${BASE_URL}/api/admin/groups/${createdGroupId}`, {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    assert(delRes.res.status === 200 && delRes.data?.deleted === true, 'Delete group failed');
    createdGroupId = null;

    console.log('ALL SMOKE TESTS PASSED!');
  } finally {
    if (createdGroupId !== null) {
      await fetch(`${BASE_URL}/api/admin/groups/${createdGroupId}`, {
        method: 'DELETE',
        headers: adminHeaders(),
      }).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
