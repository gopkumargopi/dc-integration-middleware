# CommerceTools

## `commerceToolsCodec`
Location: `src/codec/codecs/commercetools`

Connects to a commercetools instance.

See the [CORS](../../../README.md#cors-support-table) / [Server](../../../README.md#server-support-table) support tables for more information

### Configuration

```json
{
    "vendor": "commercetools",
    "codec_params": {
        "project": "<ct project key>",
        "language": "<language to prioritise>",
        "client_id": "<ct client id>",
        "client_secret": "<ct client secret>",
        "auth_url": "<ct auth url>",
        "api_url": "<ct api url>",
        "scope": "<list of scopes>"
    }
}
```

## Configuration on the vendor side

You can create new API credentials in the `Settings > Developer settings` and then go to `Create new API client`.

![](../../media/commercetoolsA.png)

Next you can select the required scopes:

- `Categories`
- `Customer groups`
- `Products (published)`

![](../../media/commercetoolsB.png)

You can then access the credentials (one time) with all the required properties:

![](../../media/commercetoolsC.png)

> Note: Product discovery uses the commercetools GraphQL
> [Product Search API](https://docs.commercetools.com/api/graphql/product-search).
> Enable Product Search for the Project and allow indexing to complete before
> using keyword or category discovery. The deprecated
> `/product-projections/search` API is not used as a fallback.

## Product and variant identifiers

The public Commerce API and `codec_params` shape are unchanged. Existing
Product ID lookups continue to work, while runtime requests can select Product
key/ID or Variant key/SKU lookup through the accepted `identifier` argument:

```ts
await commerceApi.getProducts({
    productIds: 'product-key,another-product-key',
    identifier: {
        value: 'product',
        product: 'key'
    }
})
```

Exact Product key/ID and Variant SKU reloads use GraphQL `product` queries.
Variant key reloads use GraphQL Product Search to prove that the
Product-scoped key is unique. Keyword and category discovery also use
`productsSearch` and hydrate the matching Product data in the same request.
Results retain search order.
Product Search requests are paginated in batches of at most 100 entities and
remain within the `offset + limit <= 10000` boundary. The returned `total` is
also capped at 10,000. Category-tree requests use the same 10,000-entity cap
and never request an offset at that ceiling.

Variant IDs are scoped to a Product. New persisted selections must use a
globally unique Variant key/SKU, or an object containing both Product key/ID and
Variant ID:

```ts
await commerceApi.getProduct({
    id: {
        id: 'product-id',
        variant: '1'
    },
    identifier: {
        value: 'variant',
        product: 'id',
        variant: 'id'
    }
})
```

A legacy bare Variant ID is reloaded only if it identifies exactly one Product.
An ambiguous value fails with an actionable reselection error. A legacy Product
UUID is retried as a Product ID when a configured key lookup does not find it.

The credentials in `codec_params` remain server-side middleware configuration.
This migration does not mutate persisted configuration and does not introduce a
new public credential or profile contract.
