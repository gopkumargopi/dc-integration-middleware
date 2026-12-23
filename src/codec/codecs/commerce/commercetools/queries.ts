const productVariantFields = `
	id
	key
	sku
	prices {
		id
		value {
			type
			currencyCode
			centAmount
			fractionDigits
		}
		discounted {
			value {
				type
				currencyCode
				centAmount
				fractionDigits
			}
			discount: discountRef { typeId id }
		}
		customerGroup: customerGroupRef { typeId id }
		channel: channelRef { typeId id }
		country
	}
	images {
		url
		dimensions {
			w: width
			h: height
		}
		label
	}
	attributes: attributesRaw {
		name
		value
	}
	assets {
		id
		key
		tags
		nameAllLocales { locale value }
		descriptionAllLocales { locale value }
		sources {
			uri
			key
			dimensions {
				width
				height
			}
			contentType
		}
	}
`

const productFields = `
	id
	key
	version
	createdAt
	lastModifiedAt
	productTypeRef { typeId id }
	taxCategoryRef { typeId id }
	masterData {
		published
		hasStagedChanges
		current {
			nameAllLocales { locale value }
			descriptionAllLocales { locale value }
			slugAllLocales { locale value }
			searchKeywords {
				locale
				searchKeywords { text }
			}
			categoryOrderHints { categoryId orderHint }
			categoriesRef { typeId id }
			masterVariant { ${productVariantFields} }
			variants { ${productVariantFields} }
		}
	}
`

const productFragment = `
	fragment ProductFields on Product {
		${productFields}
	}
`

export const getProductsQuery = (lookups: { name: string, field: string }[]): string => `
	query Products(${lookups.map(lookup => `$${lookup.name}: String!`).join(', ')}) {
		${lookups.map(lookup => `${lookup.name}: product(${lookup.field}: $${lookup.name}) { ...ProductFields }`).join('\n')}
	}
	${productFragment}
`

export const productSearchQuery = `
	query ProductSearch(
		$query: SearchQueryInput
		$userQuery: ProductSearchUserQueryValueInput
		$limit: Int!
		$offset: Int!
	) {
		productsSearch(
			query: $query
			userQuery: $userQuery
			limit: $limit
			offset: $offset
		) {
			total
			offset
			limit
			results {
				id
				product { ...ProductFields }
			}
		}
	}
	${productFragment}
`
