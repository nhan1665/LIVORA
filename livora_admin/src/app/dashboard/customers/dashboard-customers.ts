import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

export interface RFMSegmentItem {
  segment: string;
  count: number;
  percentage: number;
  action: string;
  badgeClass: string;
}

export interface GeographicSalesItem {
  province: string;
  ordersCount: number;
  revenue: number;
}

@Component({
  selector: 'app-dashboard-customers',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './dashboard-customers.html',
  styleUrl: './dashboard-customers.css',
})
export class DashboardCustomers implements OnInit {
  private http = inject(HttpClient);
  // The app is zoneless: async HTTP callbacks must ask Angular to re-render.
  private cdr = inject(ChangeDetectorRef);
  loadError = '';

  isLoading = true;
  summary = {
    totalCustomers: 0,
    vipCustomerCount: 0,
    repeatCustomerRate: '0%',
    averageCustomerLtv: 0,
    avgSatisfactionRating: 'Chưa có đánh giá',
    totalReviews: 0,
    refundRate: '0%',
    buyingCustomers: 0,
    vipRevenueShare: '0%',
    openContacts: 0,
    totalContacts: 0,
    contactResolutionRate: null as string | null,
  };

  rfmSegments: RFMSegmentItem[] = [];
  geographicSales: GeographicSalesItem[] = [];

  ngOnInit(): void {
    this.fetchData();
  }

  fetchData(): void {
    this.isLoading = true;
    this.loadError = '';
    const apiUrl = `${environment.apiBaseUrl}/dashboard/customers`;

    this.http.get<{ success: boolean; data: any }>(apiUrl).subscribe({
      next: (res) => {
        if (res.success && res.data) {
          this.summary = { ...this.summary, ...(res.data.summary || {}) };
          this.rfmSegments = res.data.rfmSegments || [];
          this.geographicSales = res.data.geographicSales || [];
        }
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.isLoading = false;
        this.loadError = err?.status === 401 || err?.status === 403
          ? 'Phiên đăng nhập quản trị đã hết hạn. Vui lòng đăng nhập lại.'
          : 'Không tải được số liệu từ máy chủ. Bấm "Làm mới" để thử lại.';
        this.cdr.markForCheck();
      },
    });
  }

  geoBarWidth(revenue: number): number {
    const max = Math.max(...this.geographicSales.map((g) => g.revenue), 0);
    return max > 0 ? Math.max(4, Math.round((revenue / max) * 100)) : 0;
  }

  formatCurrency(val: number): string {
    return new Intl.NumberFormat('vi-VN', {
      style: 'currency',
      currency: 'VND',
    }).format(val || 0);
  }

  refresh(): void {
    this.fetchData();
  }

  exportReport(): void {
    alert('Tính năng xuất báo cáo Phân khúc & Vòng đời khách hàng đang được xử lý sang file Excel.');
  }
}
