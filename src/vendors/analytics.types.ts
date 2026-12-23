export type AnalyticsDay = {
  date: string;
  unitsSold: number;
  revenue: number;
  orders: number;
};

export type AnalyticsOrderStatus =
  | 'new'
  | 'processing'
  | 'out_for_delivery'
  | 'delivered'
  | 'returned_or_cancelled';

export type AnalyticsOrder = {
  id: string;
  displayId: string;
  customerId: string | null;
  customerName: string;
  createdAt: string;
  amount: number;
  units: number;
  status: AnalyticsOrderStatus;
  paymentStatus: string;
  promotionTypes: ('offer' | 'flash_sale')[];
  rawStatus: string;
  history: { status: string; createdAt: string }[];
  deliveryFee: number | null;
  deliveryArea: string;
  deliveryMethod: 'delivery' | 'pickup' | null;
  rider: string | null;
  trackingStatus: string | null;
  dueAt: string | null;
  issues: { type: string; status: string }[];
  returns: { reason: string; status: string }[];
  source: 'offer' | 'marketplace' | 'direct' | 'scroll' | null;
  items: {
    id: string;
    name: string;
    subtitle: string;
    imageUrl: string;
    unitPrice: number;
    quantity: number;
  }[];
};

export type AnalyticsOffer = {
  id: string;
  name: string;
  description: string | null;
  stockLimit: number | null;
  previousRevenue: number;
  type: string;
  status: 'DRAFT' | 'SCHEDULED' | 'ACTIVE' | 'ENDED';
  startsAt: string;
  endsAt: string;
  productIds: string[];
  productNames: string[];
  views: null;
  orders: number;
  unitsSold: number;
  revenue: number;
  discountGiven: number;
  conversion: null;
  dailyTrend: AnalyticsDay[];
  customers: {
    id: string | null;
    name: string;
    createdAt: string;
    revenue: number;
    unitsSold: number;
  }[];
};

export type AnalyticsScroll = {
  id: string;
  title: string;
  caption: string;
  mediaUrl: string;
  coverUrl: string | null;
  status: string;
  createdAt: string;
  reviewedAt: string | null;
  products: {
    id: string;
    name: string;
    unitPrice: number;
    imageUrl: string | null;
  }[];
  views: null;
  orders: null;
  revenue: null;
  watchThrough: null;
  likes: number;
  shares: number;
  comments: number;
  topComments: { customerName: string; body: string; createdAt: string }[];
  approvalHistory: { label: string; date: string }[];
};

export type AnalyticsProduct = {
  id: string;
  name: string;
  category: string;
  imageUrl: string | null;
  status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' | 'DELETED';
  stock: number;
  stockStatus: 'in_stock' | 'low' | 'out_of_stock';
  rating: number | null;
  reviewCount: number;
  unitsSold: number;
  previousUnitsSold: number;
  revenue: number;
  views: number | null;
  conversion: number | null;
  saves: number | null;
  loves: number;
  addToCart: number | null;
  shares: number | null;
  lastSoldAt: string | null;
  dailyTrend: AnalyticsDay[];
  stockHistory: null;
  variants: { label: string; stock: number; unitsSold: number }[];
  activeOffer: {
    id: string;
    name: string;
    type: string;
    unitsSold: number;
    shareOfSales: number;
  } | null;
  scrolls: {
    id: string;
    title: string;
    status: string;
    likes: number;
    shares: number;
    views: number | null;
    orders: number | null;
  }[];
  latestReview: {
    comment: string;
    rating: number;
    name: string;
    createdAt: string;
  } | null;
  /** using current product fields for the current edit and inventory flows. */
  product: {
    id: string;
    vendorProfileId: string;
    name: string;
    category: string;
    mainCategory: string | null;
    subCategories: string[];
    description: string | null;
    imageUrls: string[];
    quantity: number;
    unitPrice: number;
    status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' | 'DELETED';
    createdAt: string;
    updatedAt: string;
    specifications: Record<string, string>;
    variants: {
      quantity: number;
      color?: string;
      colorHex?: string;
      size?: string;
      type?: string;
      imageIndexes?: number[];
      options?: Record<string, string>;
    }[];
  };
};

export type AnalyticsCustomerReview = {
  id: string;
  customerId: string;
  customerName: string;
  productName: string;
  productId?: string;
  mediaUrl?: string | null;
  mediaType?: string | null;
  orderDisplayId?: string | null;
  verifiedPurchase?: boolean;
  storeReply?: { comment: string; createdAt: string } | null;
  rating: number;
  comment: string;
  createdAt: string;
};

export type AnalyticsCustomerOrder = {
  id: string;
  displayId: string;
  createdAt: string;
  amount: number;
  status: AnalyticsOrderStatus;
  deliveryFee: number | null;
  items: { id: string; name: string; quantity: number; unitPrice: number }[];
};

export type AnalyticsCustomer = {
  id: string;
  userId: string | null;
  name: string;
  avatarUrl: string | null;
  city: string | null;
  state: string | null;
  memberSince: string | null;
  firstOrderAt: string;
  lastOrderAt: string;
  orders: number;
  totalSpent: number;
  periodOrders: number;
  periodSpent: number;
  isTopBuyer: boolean;
  orderHistory: AnalyticsCustomerOrder[];
  mostPurchased: { name: string; units: number }[];
  reviews: AnalyticsCustomerReview[];
};

export type CustomerAnalytics = {
  summary: {
    totalCustomers: number;
    newCustomers: number;
    returningCustomers: number;
    buyers: number;
    previousBuyers: number;
    averageSpend: number;
    repeatRate: number;
  };
  growth: { date: string; newCustomers: number; returningCustomers: number }[];
  customers: AnalyticsCustomer[];
  locations: { city: string; customers: number; orders: number }[];
  engagement: {
    followers: number | null;
    newFollowers: number | null;
    lovedOrSaved: number | null;
    loyaltyPoints: number | null;
    redeemedPoints: number | null;
    endorsements: number | null;
    newEndorsements: number | null;
    loveTrend?: { date: string; total: number }[];
    newLoves?: number;
    endorsementDetails?: {
      id: string;
      reviewerName: string;
      reason: string;
      createdAt: string;
      orderId: string;
      status: 'Confirmed' | 'Pending';
      source: 'Merchant endorsement' | 'Customer endorsement';
    }[];
    endorsementCandidates?: { customerId: string; orderId: string }[];
  };
  feedback: {
    caseSummary?: { resolved: number; total: number };
    responseMinutes?: number | null;
    previousResponseMinutes?: number | null;
    responseTrend?: { date: string; minutes: number | null }[];
    averageRating: number | null;
    reviewCount: number;
    reviews: AnalyticsCustomerReview[];
    needsResponse: {
      id: string;
      customerId: string;
      customerName: string;
      orderId: string;
      label: string;
    }[];
  };
};

export type MerchantAnalytics = {
  customerAnalytics?: CustomerAnalytics;
  updatedAt: string;
  currency: 'NGN';
  range: {
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
  };
  lowStockThreshold: number;
  summary: {
    totalProducts: number;
    activeProducts: number;
    inactiveProducts: number;
    totalSales: number;
    topPerformingItems: number;
    totalOrders: number;
    previousOrders: number;
    revenue: number;
    previousRevenue: number;
    previousUnitsSold: number;
    outOfStock: number;
    lowStock: number;
  };
  salesTrend: AnalyticsDay[];
  products: AnalyticsProduct[];
  stockAlerts: {
    id: string;
    name: string;
    stock: number;
    stockStatus: 'low' | 'out_of_stock';
  }[];
  orderStatuses: {
    status: AnalyticsOrderStatus;
    label: string;
    count: number;
  }[];
  orders: AnalyticsOrder[];
  previousOrderSignals: Pick<
    AnalyticsOrder,
    | 'status'
    | 'rawStatus'
    | 'createdAt'
    | 'dueAt'
    | 'history'
    | 'paymentStatus'
    | 'returns'
  >[];
  offers: AnalyticsOffer[];
  scrolls: AnalyticsScroll[];
  customers: {
    id: string;
    name: string;
    orders: number;
    totalSpent: number;
    lastOrderAt: string;
  }[];
  payout: { pendingAmount: number; nextPayoutAt: string | null };
};
