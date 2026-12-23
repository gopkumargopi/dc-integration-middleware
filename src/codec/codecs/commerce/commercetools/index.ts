import {
	Category,
	ClientCredentialProperties,
	ClientCredentialsConfiguration,
	CommerceAPI,
	CommonArgs,
	GetCommerceObjectArgs,
	GetProductsArgs,
	Identifiable,
	IdentifierConfig,
	OAuthRestClient,
	OAuthRestClientInterface,
	Product,
	ProductIdentifierValue
} from '../../../../common'
import _ from 'lodash'
import { CodecPropertyConfig, CommerceCodecType, CommerceCodec } from '../../core'
import { StringProperty } from '../../../cms-property-types'
import { Attribute, CTCategory, CTProduct, CTVariant, Localizable } from './types'
import { formatMoneyString } from '../../../../common/util'
import { getPageByQuery, paginate } from '../../pagination'
import { catchAxiosErrors, CodecError, CodecErrorType } from '../../codec-error'
import { fromGqlErrors, GqlResponse } from '../../../../common/graphql'
import { getProductsArgError, logResponse } from '../../common'
import { getProductsQuery, productSearchQuery } from './queries'

const entityLimit = 10000
const searchPageLimit = 100

type CodecConfig = ClientCredentialsConfiguration & {
	project: StringProperty
	scope: StringProperty
}

type GraphQlLocalizedString = {
	locale: string
	value: string
}

type GraphQlAsset = {
	id: string
	key?: string
	tags: string[]
	nameAllLocales: GraphQlLocalizedString[]
	descriptionAllLocales?: GraphQlLocalizedString[] | null
	sources: unknown[]
}

type GraphQlVariant = CTVariant & {
	assets: GraphQlAsset[]
}

type GraphQlProduct = {
	id: string
	key?: string
	version: number
	createdAt: string
	lastModifiedAt: string
	productTypeRef: { typeId: string, id: string }
	taxCategoryRef?: { typeId: string, id: string }
	masterData: {
		published: boolean
		hasStagedChanges: boolean
		current?: {
			nameAllLocales: GraphQlLocalizedString[]
			descriptionAllLocales?: GraphQlLocalizedString[]
			slugAllLocales: GraphQlLocalizedString[]
			searchKeywords: {
				locale: string
				searchKeywords: { text: string }[]
			}[]
			categoryOrderHints: { categoryId: string, orderHint: string }[]
			categoriesRef: { typeId: string, id: string }[]
			masterVariant: GraphQlVariant
			variants: GraphQlVariant[]
		}
	}
}

type GraphQlSearchResult = {
	productsSearch: {
		total: number
		offset: number
		limit: number
		results: {
			id: string
			product: GraphQlProduct
		}[]
	}
}

type ExactLookup = {
	name: string
	value: string
	field: ProductLookupField
	original: ProductIdentifierValue
}

type ProductLookupField = 'id' | 'key' | 'sku'

type CommercetoolsPage<T> = {
	data: T[]
	total: number
}

const addPageParameters = (url: string, offset: number, limit: number): string => {
	const urlObject = new URL(`http://a${url}`)
	urlObject.searchParams.append('offset', `${offset}`)
	urlObject.searchParams.append('limit', `${limit}`)
	return urlObject.toString().substring(8)
}

export class CommercetoolsCodecType extends CommerceCodecType {
	get vendor(): string {
		return 'commercetools'
	}

	get properties(): CodecConfig {
		return {
			...ClientCredentialProperties,
			project: {
				title: 'project key',
				type: 'string',
				minLength: 1
			},
			scope: {
				title: 'scope',
				type: 'string',
				maxLength: 1000
			}
		}
	}

	async getApi(config: CodecPropertyConfig<CodecConfig>): Promise<CommerceAPI> {
		return await new CommercetoolsCodec(config).init(this)
	}
}

const localize = (localizable: Localizable, args: CommonArgs): string =>
	localizable[args.language] ?? localizable.en ?? localizable[Object.keys(localizable).sort()[0]]

const localizedObject = (values: GraphQlLocalizedString[] = []): Localizable =>
	values.reduce((result, value) => {
		result[value.locale] = value.value
		return result
	}, {} as Localizable)

const fromGraphQlVariant = (variant: GraphQlVariant): CTVariant => ({
	...variant,
	assets: variant.assets.map(asset => ({
		id: asset.id,
		...(asset.key !== undefined ? { key: asset.key } : {}),
		tags: asset.tags,
		name: localizedObject(asset.nameAllLocales),
		...(asset.descriptionAllLocales != null ? {
			description: localizedObject(asset.descriptionAllLocales)
		} : {}),
		sources: asset.sources
	}))
})

const fromGraphQlProduct = (product: GraphQlProduct | null): CTProduct | null => {
	const current = product?.masterData.current
	if (!product || !current) {
		return null
	}

	return {
		id: product.id,
		...(product.key !== undefined ? { key: product.key } : {}),
		version: product.version,
		productType: product.productTypeRef,
		name: localizedObject(current.nameAllLocales),
		description: localizedObject(current.descriptionAllLocales),
		categories: current.categoriesRef,
		categoryOrderHints: _.zipObject(
			current.categoryOrderHints.map(hint => hint.categoryId),
			current.categoryOrderHints.map(hint => hint.orderHint)
		),
		slug: localizedObject(current.slugAllLocales),
		masterVariant: fromGraphQlVariant(current.masterVariant),
		variants: current.variants.map(fromGraphQlVariant),
		searchKeywords: current.searchKeywords.reduce((result, keywords) => ({
			...result,
			[keywords.locale]: keywords.searchKeywords
		}), {}),
		hasStagedChanges: product.masterData.hasStagedChanges,
		published: product.masterData.published,
		taxCategory: product.taxCategoryRef,
		createdAt: product.createdAt,
		lastModifiedAt: product.lastModifiedAt
	} as CTProduct
}

const getAttributeValue = (args: CommonArgs) => (attribute: Attribute): string => {
	if (typeof attribute.value === 'string') {
		return attribute.value
	}
	else if (typeof attribute.value.label === 'string') {
		return attribute.value.label
	}
	else if (attribute.value.label) {
		return localize(attribute.value.label, args)
	}
	else {
		return localize(attribute.value, args)
	}
}

const findPrice = (variant: CTVariant, args: CommonArgs): string => {
	const price = variant.prices &&
		(variant.prices.find(price => price.country === args.country && price.value.currencyCode === args.currency) ||
			variant.prices.find(price => price.value.currencyCode === args.currency) ||
			_.first(variant.prices))

	if (!price) {
		return '--'
	}

	return formatMoneyString((price.value.centAmount / Math.pow(10, price.value.fractionDigits)), args)
}

const mapCategory = (category: CTCategory, categories: CTCategory[], args: CommonArgs): Category => ({
	id: category.id,
	name: localize(category.name, args),
	slug: localize(category.slug, args),
	children: categories.filter(cat => cat.parent?.id === category.id).map(cat => mapCategory(cat, categories, args)),
	products: [],
	showInMenu: true
})

const mapProduct = (args: GetProductsArgs) => (product: CTProduct | null): Product | null => {
	if (!product) {
		return null
	}

	const includesMasterVariant = args.identifier?.value === 'variant' || args.identifier?.product === 'key'
	const variants = includesMasterVariant ?
		[product.masterVariant, ...product.variants] :
		(_.isEmpty(product.variants) ? [product.masterVariant] : product.variants)

	return {
		id: product.id,
		...(args.identifier && product.key !== undefined ? { key: product.key } : {}),
		name: localize(product.name, args),
		longDescription: product.description && localize(product.description, args),
		shortDescription: product.description && localize(product.description, args),
		slug: localize(product.slug, args),
		variants: variants.map(mapVariant(args)),
		categories: []
	}
}

const mapVariant = (args: GetProductsArgs) => (variant: CTVariant) => ({
	id: `${variant.id}`,
	...(args.identifier && variant.key !== undefined ? { key: variant.key } : {}),
	sku: variant.sku ?? '',
	images: variant.images,
	listPrice: findPrice(variant, args),
	salePrice: findPrice(variant, args),
	attributes: _.zipObject(variant.attributes.map(a => a.name), variant.attributes.map(getAttributeValue(args)))
})

const isIdentifierObject = (value: ProductIdentifierValue): value is { id: string, variant: string } =>
	typeof value === 'object' && value !== null

const isUuid = (value: string) =>
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

const incorrectArguments = (message: string) =>
	new CodecError(CodecErrorType.IncorrectArguments, { message })

const getLookupField = (identifier?: IdentifierConfig): ProductLookupField => {
	if (identifier?.value === 'variant') {
		return 'sku'
	}

	return identifier?.product === 'key' ? 'key' : 'id'
}

export class CommercetoolsCodec extends CommerceCodec {
	declare config: CodecPropertyConfig<CodecConfig>
	rest: OAuthRestClientInterface

	getPage = getPageByQuery('offset', 'limit', 'total', 'results')

	getLimitedPage = <T>(url: string) => async (
		page: number,
		pageSize: number
	): Promise<CommercetoolsPage<T>> => {
		const offset = page * pageSize
		const remaining = Math.max(entityLimit - offset, 0)

		if (remaining === 0) {
			return {
				data: [],
				total: entityLimit
			}
		}

		const limit = Math.min(pageSize, remaining)
		const requestUrl = addPageParameters(url, offset, limit)
		const response = await this.rest.get({ url: requestUrl })

		logResponse('get', requestUrl, response)

		return {
			data: response?.results ?? [],
			total: Math.min(response?.total ?? 0, entityLimit)
		}
	}

	async init(codecType: CommerceCodecType): Promise<CommerceCodec> {
		this.rest = OAuthRestClient({
			api_url: `${this.config.api_url}/${this.config.project}`,
			auth_url: `${this.config.auth_url}?grant_type=client_credentials`
		}, {}, {
			auth: {
				username: this.config.client_id,
				password: this.config.client_secret
			}
		})
		return await super.init(codecType)
	}

	async cacheCategoryTree(): Promise<void> {
		const categories = (await paginate<CTCategory>(
			this.getLimitedPage<CTCategory>('/categories'),
			500
		)).result
		const args = this.config as CommonArgs
		const rootCats = categories
			.filter(cat => cat.parent?.typeId !== 'category')
			.map(cat => localize(cat.slug, args))
		const mapped = categories.map(cat => mapCategory(cat, categories, args))
		this.categoryTree = mapped.filter(cat => rootCats.includes(cat.slug))
	}

	async fetch(url: string) {
		return await catchAxiosErrors(async () => (await this.rest.get({ url })).results)
	}

	private async graphQl<T>(query: string, variables: object): Promise<T> {
		const response = await this.rest.post({
			url: '/graphql',
			data: { query, variables }
		}) as GqlResponse<T>

		logResponse('post', '/graphql', response)

		if (response?.errors?.length) {
			throw new CodecError(CodecErrorType.ApiGraphQL, fromGqlErrors(response.errors))
		}

		return response?.data
	}

	private async queryExactProducts(lookups: ExactLookup[]): Promise<(CTProduct | null)[]> {
		const chunks = _.chunk(lookups, 100)
		const products: (CTProduct | null)[] = []

		for (const chunk of chunks) {
			const variables = chunk.reduce((result, lookup) => ({
				...result,
				[lookup.name]: lookup.value
			}), {})
			const query = getProductsQuery(chunk)
			const response = await this.graphQl<Record<string, GraphQlProduct | null>>(query, variables)

			products.push(...chunk.map(lookup => {
				const graphQlProduct = response?.[lookup.name] ?? null
				const product = fromGraphQlProduct(graphQlProduct)

				if (!product || !isIdentifierObject(lookup.original)) {
					return product
				}

				const variantId = lookup.original.variant
				const variant = [product.masterVariant, ...product.variants]
					.find(item => `${item.id}` === variantId)
				return variant ? product : null
			}))
		}

		return products
	}

	private createExactLookups(values: ProductIdentifierValue[], identifier?: IdentifierConfig): ExactLookup[] {
		const field = getLookupField(identifier)

		return values.map((value, index) => {
			if (isIdentifierObject(value)) {
				const productField = identifier?.product === 'key' ? 'key' : 'id'
				if (!value.id || !value.variant) {
					throw incorrectArguments('Product and Variant IDs are required for object product lookup.')
				}

				if (!Number.isInteger(Number(value.variant))) {
					throw incorrectArguments(`Variant ID "${value.variant}" must be an integer.`)
				}

				return {
					name: `product${productField === 'id' ? 'Id' : 'Key'}${index}`,
					value: `${value.id}`,
					field: productField,
					original: value
				}
			}

			return {
				name: `${field}${index}`,
				value,
				field,
				original: value
			}
		})
	}

	private async getExactProducts(values: ProductIdentifierValue[], args: GetProductsArgs): Promise<(CTProduct | null)[]> {
		let products = await this.queryExactProducts(this.createExactLookups(values, args.identifier))

		const field = getLookupField(args.identifier)
		const legacyProductIds = values
			.map((value, index) => ({ value, index }))
			.filter(({ value, index }) =>
				products[index] == null &&
				typeof value === 'string' &&
				isUuid(value) &&
				field !== 'id'
			)

		if (legacyProductIds.length > 0) {
			const legacyProducts = await this.queryExactProducts(legacyProductIds.map(({ value, index }) => ({
				name: `productId${index}`,
				value: value as string,
				field: 'id',
				original: value
			})))

			products = products.map((product, index) => {
				const legacyIndex = legacyProductIds.findIndex(item => item.index === index)
				return product ?? (legacyIndex === -1 ? null : legacyProducts[legacyIndex])
			})
		}

		return products
	}

	private async getProductsByVariant(value: string, field: 'id' | 'key'): Promise<CTProduct | null> {
		const identifier = field === 'id' ? Number(value) : value
		if (field === 'id' && !Number.isInteger(identifier)) {
			throw incorrectArguments(`Variant ID "${value}" must be an integer.`)
		}

		const response = await this.graphQl<GraphQlSearchResult>(productSearchQuery, {
			query: {
				exact: {
					field: `variants.${field}`,
					...(field === 'id' ? { fieldType: 'number' } : {}),
					value: identifier
				}
			},
			limit: 2,
			offset: 0
		})
		const products = response.productsSearch.results.map(result => fromGraphQlProduct(result.product))
		const matches = products.filter((product): product is CTProduct =>
			product !== null &&
			[product.masterVariant, ...product.variants].some(variant =>
				field === 'id' ? variant.id === identifier : variant.key === identifier
			)
		)

		const label = field === 'id' ? 'ID' : 'key'
		if (matches.length > 1 || response.productsSearch.total > 1) {
			throw incorrectArguments(
				`Variant ${label} "${value}" matches multiple Products and cannot be reloaded safely. ` +
				'Reselect the item using a globally unique Variant SKU or Product + Variant ID.'
			)
		}

		return matches[0] ?? null
	}

	private async reloadLegacyProductIds(
		values: ProductIdentifierValue[],
		products: (CTProduct | null)[]
	): Promise<(CTProduct | null)[]> {
		const legacyValues = values
			.map((value, index) => ({ value, index }))
			.filter(({ value, index }) =>
				products[index] == null &&
				typeof value === 'string' &&
				isUuid(value)
			)

		if (legacyValues.length === 0) {
			return products
		}

		const legacyProducts = await this.queryExactProducts(legacyValues.map(({ value, index }) => ({
			name: `productId${index}`,
			value: value as string,
			field: 'id',
			original: value
		})))

		return products.map((product, index) => {
			const legacyIndex = legacyValues.findIndex(item => item.index === index)
			return product ?? (legacyIndex === -1 ? null : legacyProducts[legacyIndex])
		})
	}

	private async searchProducts(query: object | undefined, userQuery: object | undefined, args: GetProductsArgs): Promise<CTProduct[]> {
		const requestedPageSize = Number(args.pageSize ?? 20)
		const pageNum = Number(args.pageNum ?? 0)
		const pageCount = args.pageCount == null ? undefined : Number(args.pageCount)
		const startOffset = pageNum * requestedPageSize
		const targetCount = Math.max(Math.min(
			pageCount == null ? entityLimit - startOffset : pageCount * requestedPageSize,
			entityLimit - startOffset
		), 0)
		const products: CTProduct[] = []
		let total = entityLimit
		let offset = startOffset

		while (products.length < targetCount && offset < entityLimit) {
			const limit = Math.min(searchPageLimit, targetCount - products.length, entityLimit - offset)
			const variables: { query?: object, userQuery?: object, limit: number, offset: number } = {
				limit,
				offset
			}
			if (query) variables.query = query
			if (userQuery) variables.userQuery = userQuery

			const response = await this.graphQl<GraphQlSearchResult>(productSearchQuery, variables)
			total = Math.min(response.productsSearch.total, entityLimit)
			products.push(...response.productsSearch.results
				.map(result => fromGraphQlProduct(result.product))
				.filter((product): product is CTProduct => product !== null))
			offset += limit

			if (offset >= total || response.productsSearch.results.length < limit) {
				break
			}
		}

		args.pageSize = requestedPageSize
		args.pageNum = pageNum
		if (pageCount !== undefined) args.pageCount = pageCount
		args.total = total

		return products
	}

	async getProduct(args: GetCommerceObjectArgs): Promise<Product> {
		if (args.id === undefined) {
			throw getProductsArgError('getProduct')
		}

		const product = await this.getRawProducts({
			...args,
			productIds: typeof args.id === 'string' ? args.id : undefined
		}, 'getProduct', [args.id])

		return mapProduct(args)(product[0])
	}

	async getRawProducts(
		args: GetProductsArgs,
		method = 'getRawProducts',
		exactValues?: ProductIdentifierValue[]
	): Promise<(CTProduct | null)[]> {
		let products: (CTProduct | null)[] = []

		if (exactValues !== undefined) {
			if (typeof exactValues[0] === 'string' && args.identifier?.value === 'variant') {
				const variantField = args.identifier.variant ?? 'sku'
				if (variantField === 'sku') {
					products = await this.getExactProducts(exactValues, args)
				} else if (variantField === 'id' && isUuid(exactValues[0] as string)) {
					products = await this.queryExactProducts([{
						name: 'productId0',
						value: exactValues[0] as string,
						field: 'id',
						original: exactValues[0]
					}])
				} else {
					products = [await this.getProductsByVariant(exactValues[0] as string, variantField)]
					products = await this.reloadLegacyProductIds(exactValues, products)
				}
			} else {
				products = await this.getExactProducts(exactValues, args)
			}
		} else if (args.productIds === '') {
			products = []
		} else if (args.productIds) {
			const values = args.productIds.split(',')
			const variantField = args.identifier?.variant ?? 'sku'
			if (args.identifier?.value === 'variant' && variantField !== 'sku') {
				products = []
				for (const value of values) {
					if (variantField === 'id' && isUuid(value)) {
						products.push((await this.queryExactProducts([{
							name: `productId${products.length}`,
							value,
							field: 'id',
							original: value
						}]))[0])
					} else {
						products.push(await this.getProductsByVariant(value, variantField))
					}
				}
				if (variantField === 'key') {
					products = await this.reloadLegacyProductIds(values, products)
				}
			} else {
				products = await this.getExactProducts(values, args)
			}
		} else if (args.keyword) {
			products = await this.searchProducts(undefined, {
				value: args.keyword,
				language: args.language ?? (this.config as CommonArgs).language ?? 'en',
				mode: 'lexical'
			}, args)
		} else if (args.category) {
			products = await this.searchProducts({
				exact: {
					field: 'categoriesSubTree',
					value: args.category.id
				}
			}, undefined, args)
		} else {
			throw getProductsArgError(method)
		}

		return products
	}

	async getProducts(args: GetProductsArgs): Promise<Product[]> {
		return (await this.getRawProducts(args, 'getProducts')).map(mapProduct(args))
	}

	async getCustomerGroups(args: CommonArgs): Promise<Identifiable[]> {
		return (await paginate<Identifiable>(this.getPage(this.rest, '/customer-groups'))).result
	}
}

export default CommercetoolsCodecType
