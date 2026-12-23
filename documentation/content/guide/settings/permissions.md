---
title: Permissions & roles
description: Add people and choose what they can see and change.
---

# Permissions & roles

Each person has an own account. For every area of the intranet you choose how much they can do there. There are no
groups, permissions are set for each user.

## Areas

| Area | What it covers |
|---|---|
| `warehouse` | Catalog, bags, locations, categories, suppliers, lists, inventory and put-away check |
| `warehouse-operations` | Purchases, reservations, transfers and print queues |
| `production` | With `admin`: changing the name, description and date of a locked series, and turning assembly guides on or off |
| `sales` | Orders, customers, the price list and documents. With `admin`: handing an order to someone else and the sales settings |
| `accounting` | Income and expenses. With `admin`: the accounting settings |
| `user` | Accounts and permissions of other people |

Production itself is open to everyone who can sign in, whatever their level.

## Levels

| Level | The person can |
|---|---|
| no permission | not open the area |
| `read` | look at everything in it |
| `write` | also add and change things |
| `admin` | also change its settings |

There are also the lowest levels `hidden` and `guest`; neither lets anyone in.

A **superuser** can do everything, whatever the permissions say. Keep it for one or two administrators.

## Add a person or change permissions

Open **Users** at the bottom of the menu. Click **New user**, or a name and then **Edit profile**.

![Editing a user with access to production and warehouse](../../img/user-permissions.webp)

1. Click **Add permission** and write the area exactly as in the table above.
2. Choose the level.
3. Click **Save**.

**Example:** a warehouse worker gets `warehouse` = `write` and `warehouse-operations` = `write`; a colleague who only looks parts up
gets `warehouse` = `read`.

When someone leaves, switch **Active** off instead of deleting the account, so that the history stays readable.

## Passwords

You change your own password in **Profile → Change password**. A forgotten password is set by someone with access to users,
under **Set new password** when editing the user.

You cannot change your own permissions.

## Related topics

- [Service tokens](service-tokens.md) — access for devices and programs
