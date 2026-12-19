# Glossary

## App Site

An app served from its own subdomain of akli.dev (pokedex., sandbox., storybook., plane.), out of its own private bucket, and published only by that app's own repo through its own Deploy Role. Every new per-app subdomain is an App Site.

## Deploy Role

The identity an app repo's CI assumes to publish its build. It trusts only that repo's `main` branch and can touch only that app's own bucket. No app repo holds long-lived AWS keys.

_Avoid_: deploy user, deploy key

## Draft

A recipe the public can't see. Every new recipe starts as a Draft, and unpublishing a Published Recipe makes it a Draft again. Every Draft is subject to Draft Expiry.

_Avoid_: unpublished recipe

## Published Recipe

A recipe anyone can read at its slug. It never expires. To be published, a recipe must be complete, and every one of its Recipe Images must be processed.

## Draft Expiry

A Draft expires 30 days after it was last created, edited or unpublished. From that moment it is gone: no one can read, list, edit or publish it. Its Recipe Images are removed with it.

## Recipe Image

One image a recipe owns, identified by the recipe's slug and its Slot. Each Recipe Image is served as three Variants.

_Avoid_: image type

## Slot

The place a Recipe Image fills in its recipe: the cover, or one step (named by its step ID). A recipe has at most one image per Slot.

## Variant

One served size of a Recipe Image: thumb, medium or full.

## Slug Lock

A recipe's slug is fixed while any of its Recipe Images is processed or still being uploaded, because the slug names where those images are stored and served from. An upload that was started but never finished stops holding the lock once the time allowed for it runs out.
