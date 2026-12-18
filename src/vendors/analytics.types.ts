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

export type MerchantAnalytics = {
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
  customers: {
    id: string;
    name: string;
    orders: number;
    totalSpent: number;
    lastOrderAt: string;
  }[];
  payout: { pendingAmount: number; nextPayoutAt: string | null };
};
