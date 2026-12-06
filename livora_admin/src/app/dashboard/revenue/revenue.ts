import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { DataTable, TableColumn } from '../../shared/data-table/data-table';
import { environment } from '../../../environments/environment';

export type RevenuePeriod = 'today' | 'week' | 'month' | 'year';

export interface RevenueStatCard {
  title: string;
  value: string;
  change: string;
  icon: string;
  isPositive: boolean;
  subtext: string;
}

export interface RevenueTransaction {
  id: string;
  orderCode: string;
  customerName: string;
  paymentMethod: string;
  createdAt: string;
  amount: number;
  status: string;
}

export interface MonthlyRevenueItem {
  label: string;
  revenue: number;
  orders: number;
}

@Component({
  selector: 'app-revenue',
  standalone: true,
  imports: [CommonModule, FormsModule, DataTable],
  templateUrl: './revenue.html',
  styleUrl: './revenue.css',
})
export class Revenue implements OnInit {
  private http = inject(HttpClient);
  // The app is zoneless: async HTTP callbacks must ask Angular to re-render.
  private cdr = inject(ChangeDetectorRef);
  loadError = '';

  // Selected Time Period
  selectedPeriod: RevenuePeriod = 'month';
  selectedYear: number = new Date().getFullYear();

  // Stats cards
  stats: RevenueStatCard[] = [
    {
      title: 'TỔNG DOANH THU',
      value: '0 ₫',
      change: '',
      icon: 'bi-cash-coin',
      isPositive: true,
      subtext: 'Đơn hàng thành công',
    },
    {
      title: 'ĐƠN HÀNG THÀNH CÔNG',
      value: '0',
      change: '',
      icon: 'bi-bag-check',
      isPositive: true,
      subtext: 'Đơn đã giao',
    },
    {
      title: 'GIÁ TRỊ ĐƠN TRUNG BÌNH',
      value: '0 ₫',
      change: '',
      icon: 'bi-receipt',
      isPositive: true,
      subtext: 'Doanh thu / đơn',
    },
    {
      title: 'KHÁCH HÀNG MUA HÀNG',
      value: '0',
      change: '',
      icon: 'bi-people',
      isPositive: true,
      subtext: 'Tổng khách hàng',
    },
  ];

  monthlyData: MonthlyRevenueItem[] = [];
  maxMonthlyRevenue: number = 0;

  // Transactions list
  transactions: RevenueTransaction[] = [];

  // Table configuration
  columns: TableColumn<RevenueTransaction>[] = [];
  currentPage: number = 1;
  itemsPerPage: number = 10;
  isLoading: boolean = false;

  // Toast feedback
  toastMessage: string | null = null;
  private toastTimeout: any;

  ngOnInit(): void {
    this.initColumns();
    this.loadRevenueData();
  }

  loadRevenueData(): void {
    this.isLoading = true;
    this.loadError = '';
    const url = `${environment.apiBaseUrl}/dashboard/revenue?period=${this.selectedPeriod}&year=${this.selectedYear}`;
    this.http.get<any>(url).subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res && res.success && res.data) {
          const { summary, change, chart, recentTransactions } = res.data;
          const money = (v: number) => Number(v || 0).toLocaleString('vi-VN') + ' ₫';

          this.stats = [
            {
              title: 'TỔNG DOANH THU',
              value: money(summary.totalRevenue),
              ...this.trend(change?.totalRevenue),
              icon: 'bi-cash-coin',
              subtext: `${summary.deliveredOrders || 0} đơn đã giao`,
            },
            {
              title: 'ĐƠN HÀNG THÀNH CÔNG',
              value: String(summary.deliveredOrders || 0),
              ...this.trend(change?.deliveredOrders),
              icon: 'bi-bag-check',
              subtext: `Trên tổng ${summary.totalOrders || 0} đơn trong kỳ`,
            },
            {
              title: 'GIÁ TRỊ ĐƠN TRUNG BÌNH',
              value: money(summary.averageOrderValue),
              ...this.trend(change?.averageOrderValue),
              icon: 'bi-receipt',
              subtext: 'Doanh thu / đơn đã giao',
            },
            {
              title: 'KHÁCH HÀNG MUA HÀNG',
              value: String(summary.buyingCustomers || 0),
              ...this.trend(change?.buyingCustomers),
              icon: 'bi-people',
              subtext: 'Khách có đơn đã giao trong kỳ',
            },
          ];

          this.monthlyData = Array.isArray(chart) ? chart : [];
          this.maxMonthlyRevenue = Math.max(...this.monthlyData.map((m) => m.revenue), 0);

          this.transactions = (Array.isArray(recentTransactions) ? recentTransactions : []).map((tx: any) => ({
            id: tx.id || tx._id,
            orderCode: tx.orderCode,
            customerName: tx.customerName,
            paymentMethod: this.formatPaymentMethod(tx.paymentMethod),
            createdAt: tx.createdAt ? new Date(tx.createdAt).toLocaleDateString('vi-VN') : '',
            amount: tx.amount || 0,
            status: tx.status === 'delivered' ? 'Hoàn thành' : 'Đang xử lý',
          }));
        }
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.isLoading = false;
        this.loadError = err?.status === 401 || err?.status === 403
          ? 'Phiên đăng nhập quản trị đã hết hạn. Vui lòng đăng nhập lại.'
          : 'Không tải được số liệu từ máy chủ. Bấm "Làm mới dữ liệu" để thử lại.';
        this.cdr.markForCheck();
      },
    });
  }

  /** Nhãn % so với kỳ trước; để trống khi kỳ trước chưa có số liệu để so sánh. */
  private trend(pct: number | null | undefined): { change: string; isPositive: boolean } {
    if (pct === null || pct === undefined) return { change: 'Chưa có kỳ trước', isPositive: true };
    return { change: `${pct >= 0 ? '+' : ''}${pct}% so với kỳ trước`, isPositive: pct >= 0 };
  }

  get hasChartData(): boolean {
    return this.monthlyData.some((m) => m.revenue > 0);
  }

  barHeight(revenue: number): number {
    return this.maxMonthlyRevenue > 0 ? Math.max(2, Math.round((revenue / this.maxMonthlyRevenue) * 100)) : 0;
  }

  formatShortMoney(v: number): string {
    if (v >= 1e9) return (v / 1e9).toFixed(1).replace(/\.0$/, '') + ' tỷ';
    if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + ' tr';
    if (v >= 1e3) return Math.round(v / 1e3) + 'k';
    return String(v);
  }

  private formatPaymentMethod(m: string): string {
    switch (m) {
      case 'cod': return 'Thanh toán COD';
      case 'bank_transfer': return 'Chuyển khoản';
      case 'online': return 'VNPAY / Thẻ trực tuyến';
      default: return m || 'COD';
    }
  }

  private initColumns(): void {
    this.columns = [
      {
        key: 'orderCode',
        label: 'MÃ ĐƠN HÀNG',
        width: '150px',
        type: 'text',
      },
      {
        key: 'customerName',
        label: 'KHÁCH HÀNG',
        type: 'text',
      },
      {
        key: 'createdAt',
        label: 'THỜI GIAN',
        width: '140px',
        type: 'text',
      },
      {
        key: 'paymentMethod',
        label: 'PHƯƠNG THỨC',
        width: '180px',
        type: 'text',
      },
      {
        key: 'amount',
        label: 'DOANH THU',
        width: '160px',
        type: 'currency',
        align: 'right',
      },
      {
        key: 'status',
        label: 'TRẠNG THÁI',
        width: '140px',
        align: 'center',
        type: 'badge',
      },
    ];
  }

  setPeriod(period: RevenuePeriod): void {
    this.selectedPeriod = period;
    this.loadRevenueData();
  }

  getPeriodLabel(period: RevenuePeriod): string {
    switch (period) {
      case 'today': return 'Hôm nay';
      case 'week': return '7 ngày qua';
      case 'month': return 'Tháng này';
      case 'year': return 'Năm ' + this.selectedYear;
    }
  }

  refreshData(): void {
    this.loadRevenueData();
    this.showToast('Dữ liệu báo cáo doanh thu đã được cập nhật từ hệ thống.');
  }

  exportReport(): void {
    this.showToast('Đang tạo và tải xuống file Excel báo cáo doanh thu...');
  }

  showToast(message: string): void {
    this.toastMessage = message;
    if (this.toastTimeout) {
      clearTimeout(this.toastTimeout);
    }
    this.toastTimeout = setTimeout(() => {
      this.toastMessage = null;
      this.cdr.markForCheck();
    }, 3200);
  }
}
