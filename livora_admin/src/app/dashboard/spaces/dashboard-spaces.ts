import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../environments/environment';

export interface TopSpaceItem {
  id: string;
  name: string;
  roomType: string;
  style: string;
  thumbnail: string;
  hotspotsCount: number;
  linkedOrders: number;
  linkedRevenue: number;
}

export interface StylePopularityItem {
  name: string;
  percentage: number;
  count: number;
}

export interface RoomDistributionItem {
  room: string;
  count: number;
  share: number;
}

@Component({
  selector: 'app-dashboard-spaces',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './dashboard-spaces.html',
  styleUrl: './dashboard-spaces.css',
})
export class DashboardSpaces implements OnInit {
  private http = inject(HttpClient);
  // The app is zoneless: async HTTP callbacks must ask Angular to re-render.
  private cdr = inject(ChangeDetectorRef);
  loadError = '';

  isLoading = true;
  summary = {
    totalSpaces: 0,
    totalHotspots: 0,
    avgHotspotsPerSpace: '0',
    comboCrossSellRate: '0%',
    customerDesigns: 0,
    deliveredOrders: 0,
  };

  topSpaces: TopSpaceItem[] = [];
  stylePopularity: StylePopularityItem[] = [];
  roomDistribution: RoomDistributionItem[] = [];

  ngOnInit(): void {
    this.fetchData();
  }

  fetchData(): void {
    this.isLoading = true;
    this.loadError = '';
    const apiUrl = `${environment.apiBaseUrl}/dashboard/spaces`;

    this.http.get<{ success: boolean; data: any }>(apiUrl).subscribe({
      next: (res) => {
        if (res.success && res.data) {
          this.summary = { ...this.summary, ...(res.data.summary || {}) };
          this.topSpaces = res.data.topSpaces || [];
          this.stylePopularity = res.data.stylePopularity || [];
          this.roomDistribution = res.data.roomDistribution || [];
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
    alert('Tính năng xuất báo cáo Chuyển đổi Không gian 3D đang được xử lý sang file Excel.');
  }
}
