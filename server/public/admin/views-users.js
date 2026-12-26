(() => {
  'use strict';

  const {
    el,
    icon,
    badge,
    formatNumber,
    formatDate,
    copyToClipboard,
    withBusy,
    toast,
    openModal,
    closeModal,
    confirmDialog,
    openDrawer,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;

  function createUsersView() {
    let container = null;
    let ctx = null;
    let unmounted = false;
    let users = [];
    let invites = [];
    let playsByUserId = new Map();
    let lastInviteCode = '';
    let searchFilter = '';

    let usersBodyEl = null;
    let invitesBodyEl = null;
    let inviteBannerEl = null;
    let inviteCodeEl = null;
    let searchInput = null;

    function openResetPasswordModal(user) {
      const passInput = el('input', {
        type: 'password',
        minlength: '8',
        maxlength: '128',
        autocomplete: 'new-password',
        placeholder: 'Minimum 8 characters',
        required: true,
      });
      const confirmInput = el('input', {
        type: 'password',
        minlength: '8',
        maxlength: '128',
        autocomplete: 'new-password',
        placeholder: 'Repeat new password',
        required: true,
      });
      const errEl = el('p', { className: 'form-error hidden', role: 'alert' });
      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary', text: 'Reset Password' });
      saveBtn.setAttribute('form', 'reset-pw-form');

      const form = el(
        'form',
        {
          id: 'reset-pw-form',
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            errEl.classList.add('hidden');
            if (passInput.value.length < 8) {
              errEl.textContent = 'Password must be at least 8 characters.';
              errEl.classList.remove('hidden');
              return;
            }
            if (passInput.value !== confirmInput.value) {
              errEl.textContent = 'Passwords do not match.';
              errEl.classList.remove('hidden');
              return;
            }
            withBusy(saveBtn, async () => {
              try {
                await api.updateUser(user.id, { newPassword: passInput.value });
                closeModal();
                toast(`Password reset for ${user.username}.`, 'ok');
              } catch (err) {
                errEl.textContent = err.message;
                errEl.classList.remove('hidden');
              }
            });
          },
        },
        el('p', { className: 'muted', text: `Set a new password for "${user.username}". Existing sessions may be revoked by the server.` }),
        el('label', { className: 'field' }, el('span', { text: 'New Password' }), passInput),
        el('label', { className: 'field' }, el('span', { text: 'Confirm Password' }), confirmInput),
        errEl
      );

      openModal({
        title: `Reset Password — ${user.username}`,
        body: form,
        footer: [
          el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancel', onClick: closeModal }),
          saveBtn,
        ],
      });
    }

    async function openSessionsDrawer(user) {
      const listWrap = el('div', { className: 'list' }, el('div', { className: 'skeleton' }));
      openDrawer({
        title: `Sessions — ${user.username}`,
        subtitle: `${user.role} · inspect and revoke active device logins`,
        body: listWrap,
      });

      const renderSessions = (sessions) => {
        if (!sessions.length) {
          listWrap.replaceChildren(el('div', { className: 'empty-state', text: 'No sessions found for this user.' }));
          return;
        }
        listWrap.replaceChildren(
          ...sessions.map((s) => {
            const revoked = Boolean(s.revokedAt);
            const expired = !revoked && s.expiresAt && Date.parse(s.expiresAt) <= Date.now();
            const statusText = revoked ? 'revoked' : expired ? 'expired' : 'active';
            const statusVariant = revoked || expired ? 'bad' : 'ok';

            return el(
              'div',
              { className: 'list-item' },
              el(
                'div',
                { className: 'list-item-meta' },
                el(
                  'div',
                  { className: 'row' },
                  el('span', { className: 'list-item-title', text: s.deviceName || 'Unknown device' }),
                  badge(s.platform || 'web', 'info'),
                  badge(statusText, statusVariant)
                ),
                el('span', { className: 'list-item-sub', text: `Last used: ${formatDate(s.lastUsedAt)} · Expires: ${formatDate(s.expiresAt)}` }),
                el('span', { className: 'muted-xs mono', text: `Created: ${formatDate(s.createdAt)}` })
              ),
              !revoked && !expired
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-danger btn-sm',
                    text: 'Revoke',
                    onClick: (e) => {
                      withBusy(e.currentTarget, async () => {
                        try {
                          await api.revokeSession(s.id);
                          toast(`Revoked session on ${s.deviceName || 'device'}.`, 'ok');
                          const refreshed = await api.listUserSessions(user.id);
                          renderSessions(refreshed);
                        } catch (err) {
                          toast(err.message, 'error');
                        }
                      });
                    },
                  })
                : null
            );
          })
        );
      };

      try {
        const sessions = await api.listUserSessions(user.id);
        renderSessions(sessions);
      } catch (err) {
        listWrap.replaceChildren(el('div', { className: 'form-error', text: err.message }));
      }
    }

    function renderUsers() {
      if (!usersBodyEl) return;
      const currentId = ctx?.getCurrentUser()?.id;
      const q = searchFilter.trim().toLowerCase();
      const filtered = q
        ? users.filter((u) => `${u.username} ${u.email || ''} ${u.role}`.toLowerCase().includes(q))
        : users;

      if (!filtered.length) {
        usersBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '6', className: 'muted', text: 'No matching users.' }))
        );
        return;
      }

      usersBodyEl.replaceChildren(
        ...filtered.map((user) => {
          const isSelf = currentId && user.id === currentId;
          const plays = user.playCount ?? playsByUserId.get(user.id) ?? 0;

          const roleSelect = el(
            'select',
            {
              className: 'select-compact',
              disabled: isSelf,
              'aria-label': `Role for ${user.username}`,
              onChange: (e) => {
                const nextRole = e.target.value;
                roleSelect.disabled = true;
                api
                  .updateUser(user.id, { role: nextRole })
                  .then(() => {
                    toast(`Updated ${user.username} role to ${nextRole}.`, 'ok');
                    return loadUsers();
                  })
                  .catch((err) => {
                    toast(err.message, 'error');
                    roleSelect.value = user.role;
                  })
                  .finally(() => {
                    roleSelect.disabled = isSelf;
                  });
              },
            },
            el('option', { value: 'member', text: 'member' }),
            el('option', { value: 'admin', text: 'admin' })
          );
          roleSelect.value = user.role;

          const toggleBtn = el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: user.isActive ? 'Disable' : 'Enable',
            disabled: isSelf,
            onClick: (e) => {
              withBusy(e.currentTarget, async () => {
                try {
                  await api.updateUser(user.id, { isActive: !user.isActive });
                  toast(`${user.username} ${user.isActive ? 'disabled' : 'enabled'}.`, 'ok');
                  await loadUsers();
                } catch (err) {
                  toast(err.message, 'error');
                }
              });
            },
          });

          const sessionsBtn = el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              title: 'View & revoke sessions',
              onClick: () => openSessionsDrawer(user),
            },
            icon('devices', 14),
            el('span', { text: 'Sessions' })
          );

          const pwBtn = el(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              title: 'Reset password',
              onClick: () => openResetPasswordModal(user),
            },
            icon('key', 14),
            el('span', { text: 'Password' })
          );

          const delBtn = el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            title: isSelf ? 'Cannot delete your own account' : 'Delete user',
            disabled: isSelf,
            onClick: (e) => {
              withBusy(e.currentTarget, async () => {
                const ok = await confirmDialog({
                  title: `Delete user "${user.username}"?`,
                  message: 'This permanently deletes the user account, sessions, likes, playlists, and play history.',
                  confirmLabel: 'Delete User',
                  danger: true,
                });
                if (!ok) return;
                try {
                  await api.deleteUser(user.id);
                  toast(`Deleted user ${user.username}.`, 'ok');
                  await loadUsers();
                } catch (err) {
                  toast(err.message, 'error');
                }
              });
            },
          }, icon('trash', 14));

          return el(
            'tr',
            null,
            el(
              'td',
              null,
              el(
                'div',
                { className: 'row-nowrap' },
                el('div', { className: 'avatar-sm', text: (user.username || '?')[0] }),
                el(
                  'div',
                  null,
                  el(
                    'div',
                    { className: 'row' },
                    el('span', { className: 'cell-primary', text: user.username }),
                    isSelf ? badge('you', 'info') : null
                  ),
                  el('div', { className: 'cell-sub', text: user.email || 'no email' })
                )
              )
            ),
            el('td', null, el('div', { className: 'row' }, badge(user.role, user.role === 'admin' ? 'ok' : ''), roleSelect)),
            el('td', null, badge(user.isActive ? 'active' : 'disabled', user.isActive ? 'ok' : 'bad')),
            el('td', { className: 'col-num mono-sm', text: formatNumber(plays) }),
            el('td', { className: 'cell-sub', text: formatDate(user.createdAt) }),
            el('td', { className: 'col-actions' }, el('div', { className: 'row' }, sessionsBtn, pwBtn, toggleBtn, delBtn))
          );
        })
      );
    }

    function renderInvites() {
      if (!invitesBodyEl) return;
      if (!invites.length) {
        invitesBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '4', className: 'muted', text: 'No invites created yet.' }))
        );
        return;
      }

      invitesBodyEl.replaceChildren(
        ...invites.map((inv) => {
          const used = Boolean(inv.usedAt);
          const expired = !used && Date.parse(inv.expiresAt) <= Date.now();
          const statusLabel = used ? 'used' : expired ? 'expired' : 'active';
          const statusVariant = used ? '' : expired ? 'bad' : 'ok';

          return el(
            'tr',
            null,
            el(
              'td',
              null,
              el('div', { className: 'cell-primary', text: inv.emailHint || 'Any email' }),
              el('div', { className: 'cell-sub', text: `Created ${formatDate(inv.createdAt)}` })
            ),
            el('td', null, badge(statusLabel, statusVariant)),
            el(
              'td',
              { className: 'cell-sub' },
              used
                ? `Used by ${inv.usedByUsername || 'user'} · ${formatDate(inv.usedAt)}`
                : `${expired ? 'Expired' : 'Expires'} ${formatDate(inv.expiresAt)}`
            ),
            el(
              'td',
              { className: 'col-actions' },
              !used
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-danger btn-sm',
                    text: 'Revoke',
                    onClick: (e) => {
                      withBusy(e.currentTarget, async () => {
                        const ok = await confirmDialog({
                          title: 'Revoke invite?',
                          message: 'This invite code will no longer work for registration.',
                          confirmLabel: 'Revoke Invite',
                          danger: true,
                        });
                        if (!ok) return;
                        try {
                          await api.deleteInvite(inv.id);
                          toast('Invite revoked.', 'ok');
                          await loadInvites();
                        } catch (err) {
                          toast(err.message, 'error');
                        }
                      });
                    },
                  })
                : el('span', { className: 'muted-xs', text: '—' })
            )
          );
        })
      );
    }

    async function loadUsers() {
      const [uList, analytics] = await Promise.all([
        api.listUsers(),
        api.analytics(90).catch(() => null),
      ]);
      if (unmounted) return;
      users = uList;
      playsByUserId = new Map();
      if (Array.isArray(analytics?.topUsers)) {
        for (const row of analytics.topUsers) {
          playsByUserId.set(row.id, Number(row.plays) || 0);
        }
      }
      renderUsers();
    }

    async function loadInvites() {
      invites = await api.listInvites();
      if (!unmounted) renderInvites();
    }

    function buildUI() {
      searchInput = el('input', {
        type: 'search',
        placeholder: 'Filter users by name, email, role...',
        value: searchFilter,
        onInput: (e) => {
          searchFilter = e.target.value;
          renderUsers();
        },
      });

      usersBodyEl = el('tbody');
      const usersCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Users' }),
            el('p', { className: 'card-subtitle', text: 'Roles, status, password resets, and active sessions (plays reflect last 90d if not supplied by user row)' })
          ),
          el('div', { className: 'input-with-icon' }, el('span', { className: 'input-icon' }, icon('search', 15)), searchInput)
        ),
        el(
          'div',
          { className: 'table-wrap' },
          el(
            'table',
            { className: 'data-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, 'User'),
                el('th', null, 'Role'),
                el('th', null, 'Status'),
                el('th', { className: 'col-num' }, 'Plays'),
                el('th', null, 'Joined'),
                el('th', { className: 'col-actions' }, 'Actions')
              )
            ),
            usersBodyEl
          )
        )
      );

      const emailInput = el('input', { type: 'email', placeholder: 'friend@example.com (optional)' });
      const ttlInput = el('input', { type: 'number', min: '1', max: '720', value: '72', required: true });
      const createInviteBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Create Invite' });

      inviteCodeEl = el('code', { className: 'code-box', text: lastInviteCode });
      const copyBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          onClick: async () => {
            const ok = await copyToClipboard(lastInviteCode);
            toast(ok ? 'Invite code copied to clipboard.' : 'Clipboard unavailable — select the code manually and copy.', ok ? 'ok' : 'warn');
          },
        },
        icon('copy', 14),
        el('span', { text: 'Copy' })
      );

      inviteBannerEl = el(
        'div',
        { className: `invite-banner ${lastInviteCode ? '' : 'hidden'}` },
        el('span', { className: 'muted', text: 'Single-use invite code (shown once — copy and share now):' }),
        el('div', { className: 'row' }, inviteCodeEl, copyBtn)
      );

      const inviteForm = el(
        'form',
        {
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(createInviteBtn, async () => {
              const payload = { ttlHours: Number(ttlInput.value) || 72 };
              if (emailInput.value.trim()) payload.emailHint = emailInput.value.trim();
              try {
                const created = await api.createInvite(payload);
                lastInviteCode = created.inviteCode || '';
                inviteCodeEl.textContent = lastInviteCode;
                inviteBannerEl.classList.toggle('hidden', !lastInviteCode);
                emailInput.value = '';
                toast('Single-use invite created.', 'ok');
                await loadInvites();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        el(
          'div',
          { className: 'field-grid' },
          el('label', { className: 'field' }, el('span', { text: 'Email Hint (optional)' }), emailInput),
          el('label', { className: 'field' }, el('span', { text: 'Expiry (hours)' }), ttlInput)
        ),
        el('div', { className: 'row' }, createInviteBtn)
      );

      invitesBodyEl = el('tbody');
      const invitesCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Invites Manager' }),
            el('p', { className: 'card-subtitle', text: 'Issue single-use registration tokens with optional email hints' })
          )
        ),
        inviteForm,
        inviteBannerEl,
        el(
          'div',
          { className: 'table-wrap' },
          el(
            'table',
            { className: 'data-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, 'Email Hint'),
                el('th', null, 'Status'),
                el('th', null, 'Details'),
                el('th', { className: 'col-actions' }, 'Actions')
              )
            ),
            invitesBodyEl
          )
        )
      );

      container.replaceChildren(usersCard, invitesCard);
    }

    async function refresh() {
      const results = await Promise.allSettled([loadUsers(), loadInvites()]);
      for (const r of results) {
        if (r.status === 'rejected' && !unmounted) {
          toast(r.reason?.message || 'Failed to load users/invites', 'error');
        }
      }
    }

    return {
      id: 'users',
      title: 'Users & Invites',
      subtitle: 'Manage accounts, roles, passwords, sessions, and invite tokens',
      async mount(target, context) {
        container = target;
        ctx = context;
        unmounted = false;
        buildUI();
        await refresh();
      },
      refresh,
      focusSearch() {
        searchInput?.focus();
      },
      unmount() {
        unmounted = true;
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.users = createUsersView;
})();
