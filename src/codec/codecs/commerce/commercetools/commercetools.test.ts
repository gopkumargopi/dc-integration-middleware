import { Request, MockFixture, massMock } from '../../../../common/test/rest-mock'
import axios, { AxiosRequestConfig } from 'axios'
import { CommerceCodec } from '../../core'
import CommercetoolsCodecType, { CommercetoolsCodec } from '.'
import {
	ctoolsCategories,
	ctoolsCustomerGroups,
	ctoolsGraphQlProduct,
	ctoolsProduct
} from './test/responses'
import { exampleCustomerGroups, exampleCategoryTree, exampleCategoryTreeEs, exampleProduct } from './test/results'
import { categoriesRequest, customerGroupsRequest, graphQlUrl, oauthRequest } from './test/requests'
import { config } from './test/config'
import { flattenConfig } from '../../../../common/util'
import { PaginationArgs } from '../../../../common/types'
import { CodecError, CodecErrorType } from '../../codec-error'

jest.mock('axios')

const productA = ctoolsGraphQlProduct('product-a-id', {
	key: 'product-a',
	variantId: 1,
	variantKey: 'variant-a',
	sku: 'sku-a'
})
const productB = ctoolsGraphQlProduct('product-b-id', {
	key: 'product-b',
	variantId: 2,
	variantKey: 'variant-b',
	sku: 'sku-b'
})

const findExactProduct = (alias: string, value: string) => {
	if (alias.startsWith('productId') || alias.startsWith('id')) {
		const matches = [
			productA,
			productB,
			ctoolsGraphQlProduct('configured-id')
		]
		return matches.find(product => product.id === value) ??
			(value === 'MissingID' || value === 'NotHere' ? null : ctoolsGraphQlProduct(value))
	}
	if (alias.startsWith('productKey') || alias.startsWith('key')) {
		return [productA, productB].find(product => product.key === value) ?? null
	}
	if (alias.startsWith('variantKey')) {
		return [productA, productB].find(product =>
			product.masterData.current.masterVariant.key === value
		) ?? null
	}
	return [productA, productB].find(product =>
		product.masterData.current.masterVariant.sku === value
	) ?? null
}

const graphQlResponse = (request: AxiosRequestConfig) => {
	const body = request.data as { variables: Record<string, any> }
	const variables = body.variables

	if (variables.query?.exact?.field === 'variants.id' || variables.query?.exact?.field === 'variants.key') {
		const identifier = variables.query.exact.value
		const field = variables.query.exact.field
		const products = identifier === 1 ? [productA, ctoolsGraphQlProduct('duplicate', {
			variantId: 1,
			variantKey: 'duplicate-key',
			sku: 'duplicate-sku'
		})] : identifier === 7 ? [ctoolsGraphQlProduct('unique-product', {
			variantId: 7,
			variantKey: 'unique-key',
			sku: 'unique-sku'
		})] : field === 'variants.key' && identifier === 'variant-a' ? [productA] : []

		return {
			data: {
				data: {
					productsSearch: {
						total: products.length,
						offset: 0,
						limit: variables.limit,
						results: products.slice(0, variables.limit).map(product => ({
							id: product.id,
							product
						}))
					}
				}
			}
		}
	}

	if (variables.userQuery || variables.query?.exact?.field === 'categoriesSubTree') {
		if (variables.userQuery?.value === 'Null asset description') {
			const matchedProducts = Array.from({ length: 3 }).map((_, index) =>
				ctoolsGraphQlProduct(`before-null-${index}`)
			)
			const product = ctoolsGraphQlProduct('155e6a5b-41e3-4ff8-8305-c89a06afe2a5')
			const productWithNullAssetDescription = {
				...product,
				masterData: {
					...product.masterData,
					current: {
						...product.masterData.current,
						masterVariant: {
							...product.masterData.current.masterVariant,
							assets: [{
								id: 'asset-without-description',
								tags: [],
								nameAllLocales: [{ locale: 'en', value: 'Asset without description' }],
								descriptionAllLocales: null,
								sources: []
							}]
						}
					}
				}
			}

			return {
				data: {
					data: {
						productsSearch: {
							total: 4,
							offset: variables.offset,
							limit: variables.limit,
							results: [...matchedProducts, productWithNullAssetDescription].map(result => ({
								id: result.id,
								product: result
							}))
						}
					}
				}
			}
		}

		const isMany = variables.userQuery?.value === 'Many' ||
			variables.query?.exact?.value === 'many-category'
		const total = isMany ? 15000 : 30
		const count = Math.min(total - variables.offset, variables.limit)
		const results = Array.from({ length: count }).map((_, index) => {
			const id = `Hit${variables.offset + index}`
			return { id, product: ctoolsGraphQlProduct(id) }
		})

		return {
			data: {
				data: {
					productsSearch: {
						total,
						offset: variables.offset,
						limit: variables.limit,
						results
					}
				}
			}
		}
	}

	return {
		data: {
			data: Object.entries(variables).reduce((result, [alias, value]) => ({
				...result,
				[alias]: findExactProduct(alias, `${value}`)
			}), {})
		}
	}
}

const commerceRequests: MockFixture = {
	get: {
		'https://api.europe-west1.gcp.commercetools.com/test/categories?offset=0&limit=500': {
			data: ctoolsCategories
		},
		'https://api.europe-west1.gcp.commercetools.com/test/customer-groups?offset=0&limit=20': {
			data: ctoolsCustomerGroups
		}
	},
	post: {
		[graphQlUrl]: graphQlResponse,
		'https://auth.europe-west1.gcp.commercetools.com/oauth/token?grant_type=client_credentials': {
			data: {
				access_token: 'token',
				token_type: 'Bearer',
				expires_in: 172775,
				scope: 'view_published_products:test view_product_selections:test view_categories:test view_customer_groups:test'
			}
		}
	}
}

describe('commercetools integration', function() {
	let codec: CommerceCodec
	let requests: Request[]

	beforeEach(async () => {
		jest.resetAllMocks()
		requests = []
		massMock(axios, requests, commerceRequests)
		codec = new CommercetoolsCodec(flattenConfig(config))
		await codec.init(new CommercetoolsCodecType())
	})

	const productRequests = () => requests.filter(request => request.url === graphQlUrl)

	test('reloads one Product by ID through GraphQL', async () => {
		await expect(codec.getProduct({ id: 'ExampleID' })).resolves.toEqual(exampleProduct('ExampleID'))

		expect(requests[0]).toEqual(oauthRequest)
		expect(productRequests()).toHaveLength(1)
		expect(productRequests()[0].config.data.variables).toEqual({ id0: 'ExampleID' })
		expect(productRequests()[0].config.data.query).toContain('product(id: $id0)')
		expect(productRequests()[0].config.data.query).not.toContain('productProjectionSearch')
	})

	test('reloads Products by key in request order', async () => {
		const products = await codec.getProducts({
			productIds: 'product-b,missing,product-a',
			identifier: {
				value: 'product',
				product: 'key'
			}
		})

		expect(productRequests()).toHaveLength(1)
		expect(productRequests()[0].config.data.variables).toEqual({
			key0: 'product-b',
			key1: 'missing',
			key2: 'product-a'
		})
		expect(products.map(product => product && product.id)).toEqual(['product-b-id', null, 'product-a-id'])
	})

	test.each([
		['key', 'variant-a', 'product-a-id'],
		['sku', 'sku-b', 'product-b-id']
	] as const)('reloads a Product by Variant %s', async (variant, value, productId) => {
		const product = await codec.getProduct({
			id: value,
			identifier: {
				value: 'variant',
				variant
			}
		})

		expect(product.id).toBe(productId)
		if (variant === 'key') {
			expect(productRequests()[0].config.data.variables.query).toEqual({
				exact: {
					field: 'variants.key',
					value
				}
			})
		} else {
			expect(productRequests()[0].config.data.query).toContain('product(sku: $sku0)')
		}
	})

	test('preserves legacy Product ID reload with a configured key', async () => {
		const id = '11111111-1111-4111-8111-111111111111'
		const product = await codec.getProduct({
			id,
			identifier: {
				value: 'product',
				product: 'key'
			}
		})

		expect(product.id).toBe(id)
		expect(productRequests()).toHaveLength(2)
		expect(productRequests()[0].config.data.query).toContain('product(key: $key0)')
		expect(productRequests()[1].config.data.query).toContain('product(id: $productId0)')
	})

	test('loads a composite Product and Variant ID through direct GraphQL', async () => {
		const product = await codec.getProduct({
			id: {
				id: 'product-b-id',
				variant: '2'
			},
			identifier: {
				value: 'variant',
				variant: 'id'
			}
		})

		expect(product.id).toBe('product-b-id')
		expect(product.variants.some(variant => variant.id === '2')).toBe(true)
		expect(productRequests()[0].config.data.query).toContain('product(id: $productId0)')
	})

	test('resolves a unique legacy bare Variant ID', async () => {
		const product = await codec.getProduct({
			id: '7',
			identifier: {
				value: 'variant',
				variant: 'id'
			}
		})

		expect(product.id).toBe('unique-product')
		expect(productRequests()[0].config.data.variables.query).toEqual({
			exact: {
				field: 'variants.id',
				fieldType: 'number',
				value: 7
			}
		})
	})

	test('rejects an ambiguous legacy bare Variant ID', async () => {
		await expect(codec.getProduct({
			id: '1',
			identifier: {
				value: 'variant',
				variant: 'id'
			}
		})).rejects.toMatchObject({
			type: CodecErrorType.IncorrectArguments,
			message: expect.stringContaining('matches multiple Products')
		} as Partial<CodecError>)
	})

	test('rejects malformed composite identifiers', async () => {
		await expect(codec.getProduct({
			id: {
				id: 'product-a-id',
				variant: 'not-a-number'
			},
			identifier: {
				value: 'variant',
				variant: 'id'
			}
		})).rejects.toMatchObject({
			type: CodecErrorType.IncorrectArguments
		})
		expect(productRequests()).toHaveLength(0)
	})

	test('reloads keyword search results with Product Search', async () => {
		const result = await codec.getProducts({ keyword: 'Hit' })

		expect(result).toEqual(Array.from({ length: 30 }).map((_, index) => exampleProduct(`Hit${index}`)))
		expect(productRequests()).toHaveLength(1)
		expect(productRequests()[0].config.data.variables).toMatchObject({
			userQuery: {
				value: 'Hit',
				language: 'en',
				mode: 'lexical'
			},
			limit: 100,
			offset: 0
		})
	})

	test('reloads category search results with Product Search', async () => {
		const products = await codec.getProducts({
			category: {
				children: [],
				products: [],
				id: 'men-id',
				name: 'Men',
				slug: 'men',
				showInMenu: true
			}
		})

		expect(products).toHaveLength(30)
		expect(productRequests()[0].config.data.variables.query).toEqual({
			exact: {
				field: 'categoriesSubTree',
				value: 'men-id'
			}
		})
	})

	test('normalizes Product Search assets with a null description', async () => {
		const products = await codec.getProducts({ keyword: 'Null asset description' })

		expect(products).toHaveLength(4)
		expect(products[3]).toEqual(expect.objectContaining({
			id: '155e6a5b-41e3-4ff8-8305-c89a06afe2a5'
		}))
	})

	test('uses Product Search pagination and caps requests at 100 results', async () => {
		const args = {
			keyword: 'Hit',
			pageNum: 0,
			pageSize: 150,
			pageCount: 1
		} as PaginationArgs

		const result = await codec.getProducts(args)

		expect(result).toHaveLength(30)
		expect(productRequests()).toHaveLength(1)
		expect(productRequests()[0].config.data.variables).toMatchObject({
			limit: 100,
			offset: 0
		})
		expect(args.total).toBe(30)
	})

	test.each([
		['keyword', { keyword: 'Many' }],
		['category', {
			category: {
				children: [],
				products: [],
				id: 'many-category',
				name: 'Many',
				slug: 'many',
				showInMenu: true
			}
		}]
	])('keeps %s pagination inside the Commercetools entity limit', async (_type, query) => {
		const args = {
			...query,
			pageNum: 499,
			pageSize: 20
		}

		const result = await codec.getProducts(args)

		expect(result).toHaveLength(20)
		expect(productRequests()).toHaveLength(1)
		expect(productRequests()[0].config.data.variables).toMatchObject({
			limit: 20,
			offset: 9980
		})
		expect(args).toMatchObject({
			pageNum: 499,
			pageSize: 20,
			total: 10000
		})
	})

	test.each([
		['keyword', { keyword: 'Many' }],
		['category', {
			category: {
				children: [],
				products: [],
				id: 'many-category',
				name: 'Many',
				slug: 'many',
				showInMenu: true
			}
		}]
	])('does not request %s pagination at offset 10000', async (_type, query) => {
		const args = {
			...query,
			pageNum: 500,
			pageSize: 20
		}

		await expect(codec.getProducts(args)).resolves.toEqual([])
		expect(productRequests()).toHaveLength(0)
		expect(args).toMatchObject({
			pageNum: 500,
			pageSize: 20,
			total: 10000
		})
	})

	test('category pagination does not request offsets at the entity limit', async () => {
		const api = codec as CommercetoolsCodec
		const restGet = jest.fn()
		api.rest = {
			...api.rest,
			get: restGet
		}

		await expect(api.getLimitedPage('/categories')(20, 500)).resolves.toEqual({
			data: [],
			total: 10000
		})
		expect(restGet).not.toHaveBeenCalled()
	})

	test('returns a missing exact Product as null', async () => {
		await expect(codec.getProduct({ id: 'MissingID' })).resolves.toBeNull()
	})

	test('preserves missing positions in multiple exact reloads', async () => {
		const products = await codec.getRawProducts({
			productIds: 'ExampleID,NotHere,ExampleID2'
		})

		expect(products).toEqual([
			expect.objectContaining({ id: 'ExampleID' }),
			null,
			expect.objectContaining({ id: 'ExampleID2' })
		])
	})

	test('throws GraphQL errors explicitly', async () => {
		;(axios.create as jest.Mock).mockImplementationOnce(() => {
			const client = jest.requireActual('axios').create()
			client.request = jest.fn().mockResolvedValue({
				data: {
					data: null,
					errors: [{ message: 'Product Search is unavailable' }]
				}
			})
			return client
		})

		const failingCodec = new CommercetoolsCodec(flattenConfig(config))
		await failingCodec.init(new CommercetoolsCodecType())

		await expect(failingCodec.getProducts({ keyword: 'Hit' })).rejects.toMatchObject({
			type: CodecErrorType.ApiGraphQL
		})
	})

	test('getCategory', async () => {
		const category = await codec.getCategory({ slug: 'root-men' })

		expect(requests[1]).toEqual(categoriesRequest)
		expect(category.products).toHaveLength(30)
	})

	test('getCategoryTree', async () => {
		const categoryTree = await codec.getCategoryTree({})
		expect(requests).toEqual([oauthRequest, categoriesRequest])
		expect(categoryTree).toEqual(exampleCategoryTree)
	})

	test('getCategoryTree localized', async () => {
		const localized = new CommercetoolsCodec({ ...flattenConfig(config), language: 'es' })
		await localized.init(new CommercetoolsCodecType())
		expect(await localized.getCategoryTree({})).toEqual(exampleCategoryTreeEs)
	})

	test('getCustomerGroups', async () => {
		await expect(codec.getCustomerGroups({})).resolves.toEqual(exampleCustomerGroups)
		expect(requests).toEqual([oauthRequest, customerGroupsRequest])
	})

	test('does not use deprecated Product Projection Search', async () => {
		await codec.getProducts({ keyword: 'Hit' })
		expect(requests.every(request => !request.url.includes('/product-projections/search'))).toBe(true)
	})

	test('keeps raw product data compatible with the existing identifier shape', async () => {
		await expect(codec.getRawProducts({ productIds: 'ExampleID' })).resolves.toEqual([
			expect.objectContaining({
				id: 'ExampleID',
				masterVariant: expect.objectContaining({
					id: 1,
					attributes: ctoolsProduct('ExampleID').masterVariant.attributes
				})
			})
		])
	})
})
