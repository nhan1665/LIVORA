import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

export interface TopProductItem {
  id: string;
  sku: string;
  name: string;
  slug: string;
  categoryName: string;
  price: number;
  stock: number;
  sold: number;
  revenueGenerated: number;
  thumbnail: string;
}

export interface LowStockItem {
  id: string;
  sku: string;
  name: string;
  stock: number;
  price: number;
  thumbnail: string;
}

export interface CategoryPerfItem {
  name: string;
  productCount: number;
  totalStock: number;
  totalSold: number;
  revenue: number;
}

@Component({
  selector: 'app-dashboard-products',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './dashboard-products.html',
  styleUrl: './dashboard-products.css',
})
export class DashboardProducts implements OnInit {
  private http = inject(HttpClient);
  // The app is zoneless: async HTTP callbacks must ask Angular to re-render.
  private cdr = inject(ChangeDetectorRef);
  loadError = '';

  isLoading = true;
  summary = {
    totalProducts: 0,
    totalInventoryValue: 0,
    lowStockCount: 0,
    outOfStockCount: 0,
    slowMovingCount: 0,
    inventoryTurnoverRate: null as string | null,
  };

  topSelling: TopProductItem[] = [];
  lowStockWarnings: LowStockItem[] = [];
  categoryPerformance: CategoryPerfItem[] = [];
  bcgMatrix = {
    stars: [] as TopProductItem[],
    cashCows: [] as TopProductItem[],
    questionMarks: [] as TopProductItem[],
    dogs: [] as TopProductItem[],
  };

  toastMessage: string | null = null;

  ngOnInit(): void {
    this.loadData();
  }

  loadData(): void {
    this.isLoading = true;
    this.loadError = '';
    this.http.get<any>(`${environment.apiBaseUrl}/dashboard/products`).subscribe({
      next: (res) => {
        this.isLoading = false;
        if (res && res.success && res.data) {
          this.summary = { ...this.summary, ...(res.data.summary || {}) };
          this.topSelling = res.data.topSelling || [];
          this.lowStockWarnings = res.data.lowStockWarnings || [];
          this.categoryPerformance = res.data.categoryPerformance || [];
          this.bcgMatrix = res.data.bcgMatrix || this.bcgMatrix;
        }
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

  formatCurrency(val: number): string {
    return Number(val || 0).toLocaleString('vi-VN') + ' ₫';
  }

  getCategoryPercentage(revenue: number): number {
    const total = this.categoryPerformance.reduce((sum, c) => sum + c.revenue, 0) || 1;
    return Math.round((revenue / total) * 100);
  }

  refresh(): void {
    this.loadData();
    this.showToast('Đã làm mới dữ liệu tồn kho & sản phẩm.');
  }

  exportReport(): void {
    this.showToast('Đang xuất báo cáo phân tích tồn kho...');
  }

  private showToast(msg: string): void {
    this.toastMessage = msg;
    setTimeout(() => {
      this.toastMessage = null;
      this.cdr.markForCheck();
    }, 3000);
  }
}

