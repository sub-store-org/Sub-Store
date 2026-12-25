// Keep manual subscriptions first, then append matches in subscription order.
export function resolveCollectionSubscriptions(collection, subs) {
    const names = [...(collection.subscriptions || [])];
    const tags = collection.subscriptionTags;
    if (!Array.isArray(tags) || !tags.length) return names;

    const selected = new Set(names);
    const linked = new Set(tags);
    for (const sub of subs) {
        if (
            Array.isArray(sub?.tag) &&
            !selected.has(sub.name) &&
            sub.tag.some((tag) => linked.has(tag))
        ) {
            selected.add(sub.name);
            names.push(sub.name);
        }
    }
    return names;
}
